# PDF reading order is rebuilt from page geometry; columns are no longer a refusal

PDF intake refused any document where most text-bearing pages had columns (`pdf-multi-column`), and admitted the rest with column-unaware assembly, so the columnar pages of a mostly single-column PDF came out with lines woven across columns and no disclosure. The readers this product is for bring exactly these documents — newsletters, magazine issues, pamphlets printed as two-page spreads — and none of the real samples carried a tagged structure tree. We decided that ingest rebuilds each page's **reading order** from where its text sits: find the fold of a two-page spread and read the left page before the right; split the page top to bottom into full-width elements (titles, standfirsts, spanning figures) and column groups; read each column down before the next, left to right; columns are found from the gaps in the text, so a column that narrows around a photo — even a round one — is still one column. Boxed sidebars and margin captions are read where the geometry places them, as ordinary blocks.

Every page is handled this way, so the document-level columnar vote no longer gates anything and `pdf-multi-column` is removed: readable text is never refused (ADR 0003). Where the rebuild is unsure of a page's order — overlapping regions, display type set over a photo, no clean gutter — the article is admitted **flagged**, and the limit note names those pages ("The reading order on pages 1 and 20 was worked out from the layout and may be out of sequence. See the original."). Confident pages carry no note. The acceptance bar is zero silent misorders: a page that is out of order against the reviewed ground truth must be one of the flagged pages.

## Considered options

- **The PDF's own structure tree (tagged PDF)** — deferred, not rejected: precise where present, but none of the motivating documents are tagged. It can later take precedence over geometry when present.
- **Admit in stream order, flagged** (rejected): honest about the limit but still unreadable — garbage with a label.
- **Let readers fix order with a new "move block" correction** (rejected as the answer): it hands the reconstruction to the reader the product is meant to spare. Corrections (ADR 0014) still repair whatever the rebuild gets wrong.
- **Keep refusing majority-columnar documents** (rejected): refuses the readable text ADR 0003 promises to admit.

## Consequences

- ADR 0003's list of remaining refusals loses "multi-column"; scanned PDFs, DRM, and documents with no extractable text remain refusals.
- Pull quotes (article text repeated in display type) are read where they sit and can duplicate a passage; the reader can hide one with a correction.
- A magazine issue stays one article. Its chapters, one per magazine article, come from the PDF's outline: each top-level entry starts a chapter where its destination lands and names it, and without a usable outline the chapters fall back to the shallowest headings. It is never split into a book of chapter articles the way an EPUB is, because replacing an article with chapter articles would move the anchors of saved positions, highlights, and notes ([ADR 0011](0011-reading-identity-and-collection-ownership.md)). Pages outside any magazine article (cover, contents, ads) are not detected or dropped, and an article "continued on p. X" is not joined together; readers hide or skip these with corrections. Issue #121.

  **Amendment (issue #208, ADR 0023):** the reader may now choose, when adding a PDF, to add it as a book: its chapters come from the outline (or, with none, its headings) and each becomes a chapter article, as an EPUB's do. Nothing is anchored yet at that moment, so no saved position, highlight, or note moves. The default for a PDF is still one article, and an article already in the library is never split into a book.

- Articles already in the library are not touched. Their order improves only through reprocessing, which stays the reader's explicit choice.
