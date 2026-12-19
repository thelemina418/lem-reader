# Printed pages keep the PDF beside its text, never in place of it

ADR 0016 reflows magazine-style PDFs into text by rebuilding reading order from page geometry, but for some documents — magazines, designed pamphlets — the layout is part of the reading, and readers want to see the pages as printed. We decided to add **printed pages**: a view of a PDF article's own pages, offered alongside its text rather than as a different kind of article. The text is always ingested and stays the article: pages and scrolling, Contents, read-aloud, block stepping, and screen-reader access are unchanged, and the reader switches between the text and printed pages without losing their place. Choosing printed pages when adding a PDF only sets which way it opens; it is never chosen for the reader.

Highlights stay anchored to the text (ADR 0011's identity, the existing grapheme range + quote). On a printed page a selection of the PDF's own text is matched back to the article's text; if it cannot be matched exactly the highlight is refused with a pointer to the text, and an existing highlight that cannot be drawn on its page is listed as not shown there. Nothing is ever placed approximately.

To draw pages, Keepbook now keeps the PDF file — but only for articles (or PDF books) with printed pages turned on; turning them off deletes it. This reverses the blanket "Keepbook does not keep original files": the promise becomes conditional on the reader's choice. A kept file is part of the article: it travels in export/import and in sync (ADR 0018), and a device that receives the article without its file says so and asks for the file rather than silently dropping the view. Printed pages can be turned on later by choosing the same file again, checked against the saved fingerprint as reprocessing does. Ingest also now records each block's page number as ingest evidence (re-derived on reprocessing), so switching views can keep the reader's place; positions on the page stay out of the text model.

## Considered options

- **Printed pages as a kind of article, with no reflowed text** (rejected): leaves screen-reader, zoom, read-aloud, and reduced-distraction readers with nothing usable, against the reader-choice and accessibility constraints.
- **A third reading mode** (rejected): every "both reading modes" behaviour (margin notes, block stepping, read-aloud, full-page reading) would need a fixed-page meaning. As a separate view, printed pages declare what they support instead.
- **Highlights anchored to page coordinates** (rejected): easier to draw, but it splits annotations so margin notes, the Notebook, and export no longer see them all.
- **Keep every PDF's file** (rejected): stores files readers never asked to keep. **Keep nothing and re-pick the file each session** (rejected): unusable.
- **Admit scanned PDFs as printed pages only** (deferred): they remain a refusal; an article with no text breaks the accessibility floor. A separate decision, likely with OCR.

## Consequences

- First version supports page turning, zoom, Contents jumps, highlights, and notes through the annotation panel; read-aloud, block stepping, and margin notes stay in the reading modes. The view tells screen-reader users the text is where the article reads in order.
- Corrections (ADR 0014) apply only to the text; printed pages always show the document as printed, so a hidden pull quote still appears on its page.
- A PDF book with printed pages keeps one file; each chapter shows the pages its text spans, and a page shared by two chapters appears in both.
- Articles already in the library gain page numbers only through reprocessing.
- The 10 MB PDF cap is unchanged here, though many magazine issues exceed it. Large uploads already reach extraction through staged storage (ADR 0026); raising the cap itself is #235 (since raised to 100 MB: ADR 0028). Tracked in #234.
