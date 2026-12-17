# A PDF is titled by its own declared or printed title before its filename

A PDF often carries no usable document information title, and its filename is rarely its title: _In Defense of Marxism_ arrived as "trotsky". We decided (issue #188, settled in triage) that ingest tries, in order: the document information `/Title`, the XMP `dc:title`, the title of an outline whose single top-level entry wraps every other entry, the title printed on the title page, then the filename without `.pdf`, and finally "PDF document". Each of the first four must pass the same sanity check (`isSanePdfTitle`), which rejects producer filler such as "Untitled", "Microsoft Word - …" or Word's generated "Word Bookmarks" outline root.

The title-page title is the single largest line on the first page that has text. It must be set at least `headingFontRatio` × the body size and be at most 15 words. A tie for the largest size gives no title. Only the first page is read, because a later page can carry larger text that is not the title: that book's "Contents" is 24.8 pt.

This supersedes the earlier chain (Info title → filename → "PDF document", D11-07 in the frozen planning archive). The body's first heading is still dropped when it repeats the chosen title (D11-09), and a PDF book takes its title from the same chain.

## Considered options

- **Keep the filename ahead of the title page** (rejected): it is predictable, but readers then see slugs like "trotsky" and have to fix them by hand.
- **Use the largest text anywhere in the document** (rejected): contents pages and section openers outsize real titles.

## Consequences

- The chain applies at ingest and on reprocessing (PDF repair) only. Existing articles are not migrated, and a display title the reader set always wins.
- A repair keeps a saved title heading that the new chain would drop, because dropping it would move every text coordinate. That work shows its title twice until it is added afresh.
- Readers never see which tier named the PDF. The ingest evidence records it (`titleSource`) for debugging.
- The title-page rule can misfire on mastheads and similar. `npm run calibrate:pdf-titles` replays the chain over the local calibration corpus and lists every changed title, so an owner can review it. A wrong title is fixed by narrowing the guard for that case.
