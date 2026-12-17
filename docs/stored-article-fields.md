# Adding a field to the stored article

Use this checklist when you add a field to the stored article
(`ArticleSchema` in `src/content/schema.ts`), especially evidence written at
ingest under `ingestionMeta`. A stored-article field has to survive every path
below. Each path lists the test that already pins one field there. For your
new field, extend that test or copy it.

The worked example is `ingestionMeta.outlineChapters` (#121): PDF outline
chapter evidence that every re-derivation of the work structure needs.

## Before you start: the schema is the gate

`ArticleSchema` and `IngestionMetaSchema` are `z.object`s, which strip
unknown keys. Every read parses the stored row: `dexieLibrarySource.open`,
the reprocess and repair loaders, and bundle validation. A field that is
missing from the schema therefore vanishes the first time anything reads the
row. Declare it there first.

Make the field additive-optional (`.optional()`, never a new required key). When it is absent, the row
must mean exactly what it meant before the field existed, so legacy rows and
other sources parse unchanged. Tests should assert that the key is **absent**
on rows that never had it, not merely `undefined`
(`expect(Object.keys(meta)).not.toContain("field")`).

## Paths

| Path                                                     | What must hold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Pinning test (`outlineChapters`)                                                                                                                                                                                                                                                 | Template for a new field                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Ingest** (`server/`)                                   | The pipeline writes the field, and leaves it absent when there is nothing to record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `tests/unit/server/ingest-pdf-outline-chapters.spec.ts`: "keeps the structure of a PDF with no outline exactly as before"                                                                                                                                                        | The ingest spec for your source format                                                                                             |
| **Persistence** (Dexie row write/read)                   | `dexieLibrarySource.save` followed by `open` returns the field unchanged. A non-indexed row property needs **no** Dexie version bump and no upgrade callback; see the note on the `articles` table in `src/persistence/db.ts`. An indexed field needs a new `this.version(n)` block plus a migration spec (`tests/unit/persistence/*-migration.spec.ts`).                                                                                                                                                                                                                        | `tests/unit/portability/outline-chapters-roundtrip.test.ts` (saves and reads through the real `dexieLibrarySource`); `tests/unit/content/structure.test.ts`: "keeps PDF outline chapter evidence through a stored and exported row (issue #121)" (schema and JSON serialization) | Same                                                                                                                               |
| **Export / import** (`src/portability/`)                 | `buildBundle` → `validateBundle` → `resolveImportPlan` → `applyImport` on a fresh library re-lands the field unchanged, and rows without it stay without it. A field nested in an article rides `ArticleSchema` composition, so it needs no new envelope block. #121 needed no `BUNDLE_WRITER_VERSION` bump. Bump it only if an older importer silently stripping the field would lose something the reader made. If an incoming value can be inconsistent with its row, strip it on import rather than trust it, as `bundle-v9-structure.spec.ts` does for structure snapshots. | `tests/unit/portability/outline-chapters-roundtrip.test.ts`                                                                                                                                                                                                                      | `added-at-roundtrip.test.ts`, or `outline-chapters-roundtrip.test.ts` for an `ingestionMeta` field                                 |
| **Reprocessing** (`src/persistence/reprocessStore.ts`)   | Decide whether the field is **re-derived** or **carried over**. `adoptCandidate` takes the fresh ingest's `ingestionMeta` wholesale, so ingest evidence is re-derived, and a stale saved value must not leak into the new revision. Reader-owned fields are carried over only if they are listed in `READER_OWNED`. Book reprocessing (`previewBookReprocess`) does the same per chapter and re-adds `bookId`.                                                                                                                                                                   | `tests/unit/persistence/reprocess-outline-chapters.test.ts` (fresh chapters land; stale ones are dropped when the fresh ingest has none)                                                                                                                                         | Same, or `reprocess.test.ts` ("applies the new revision and carries over position, annotations, tags, …") for a reader-owned field |
| **PDF repair** (`src/persistence/pdfRepairStore.ts`)     | A repair rebuilds the article from the saved row (`...article`). Saved evidence that depends on block positions must be stripped and re-derived from the corrected article; otherwise it is carried over silently. The preview must show any chapter change that the field causes.                                                                                                                                                                                                                                                                                               | `tests/unit/persistence/pdf-repair.test.ts`: "shows outline chapters a repair adds and requires accepting the collection entries they move (issue #121)"                                                                                                                         | Same                                                                                                                               |
| **Corrections** (`src/content/corrections/`)             | Applying corrections produces a new block list. A field that holds block indices must be re-mapped onto the corrected blocks (`correctedOutlineChapters` in `correctedStructure.ts`, applied in `engine.ts`), and entries whose block was hidden must be dropped.                                                                                                                                                                                                                                                                                                                | `tests/unit/content/corrections-engine.test.ts`, "PDF outline chapters of the corrected article (issue #121)": "keeps outline chapters' ids and titles when a paragraph is hidden", "drops a hidden destination's chapter"                                                       | Same                                                                                                                               |
| **Structure re-derivation** (`src/content/structure.ts`) | `structureSourceOf` is the **only** way a stored article becomes `deriveWorkStructure` input. If the derivation needs the field, add it there, never at a call site. The call sites are the reprocess and repair stores, `chapterTargets.ts` (the reader's structure for legacy rows that have no snapshot), and corrected structure.                                                                                                                                                                                                                                            | `tests/unit/content/structure.test.ts`, "deriveWorkStructure — PDF outline chapters (issue #121)": "re-derives the same chapter ids from a saved article"; `ingest-pdf-outline-chapters.spec.ts`: "re-derives the same chapter ids from the saved article"                       | Same                                                                                                                               |
| **PDF book split** (`src/ingestion/contents/pdfBook.ts`) | The split rebuilds each chapter's `ingestionMeta` field by field, so a new field reaches a PDF book only if you place it on the chapter or on the `Book` row. See [The PDF book split](#the-pdf-book-split).                                                                                                                                                                                                                                                                                                                                                                     | — (`outlineChapters` is not placed on book chapters)                                                                                                                                                                                                                             | `pdf-book-split.test.ts`, "unplaced outline entries of a PDF book (issue #225)"                                                    |

## The PDF book split

When the reader adds a PDF as a book, the whole-PDF article is never saved.
`splitPdfBook` (`src/ingestion/contents/pdfBook.ts`) saves the chapter
articles and the `Book` row instead, and it builds each chapter's
`ingestionMeta` **field by field**. A new `ingestionMeta` field therefore
does not reach a PDF book unless you place it there explicitly:

- **On the chapter**, if the evidence belongs to a slice of the source, such
  as `readingOrderUncertainPages`, which is filtered to the chapter's pages.
- **On the `Book` row**, if it is evidence about the whole source file,
  which the book row represents (`originalFileHash`). Declare it on
  `BookSchema` in `src/content/schema.ts`, additive-optional, with the key
  absent when there is nothing to record.

Book-level evidence is re-derived, never carried over:
`previewBookReprocess` divides the re-read PDF through `carryPdfChoice` →
`splitPdfBook`, and the proposed book spreads that fresh book. Only the
reader-owned book fields (`tags`, `addedAt`, the chapter choice and the
reader display overrides) are carried from the saved book. Book rows travel
whole as `BookSchema` in the export bundle, so a `Book` field needs no new
envelope block.

The worked example is `Book.unplacedOutlineEntries` (#225). Its pinning
tests:

| Path                  | Pinning test (`Book.unplacedOutlineEntries`)                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Split**             | `tests/unit/ingestion/pdf-book-split.test.ts`, "unplaced outline entries of a PDF book (issue #225)": the entries land on the book and on no chapter; the key is absent when every entry landed                      |
| **Book reprocessing** | `tests/unit/persistence/reprocess-book.test.ts`: "puts the fresh ingest's unplaced outline entries on the proposed book (issue #225)", "never carries saved unplaced outline entries the fresh ingest no longer has" |
| **Export / import**   | `tests/unit/portability/book-unplaced-outline-roundtrip.spec.ts`                                                                                                                                                     |

## Paths that only read

These paths read `ingestionMeta` but do not rewrite it. Check them when your
field is something the reader sees or something the library groups by:

- **Library snapshot and grouping** (`src/ingestion/library/librarySnapshot.ts`,
  `libraryFilter.ts`, `src/persistence/booksStore.ts`, `src/portability/conflicts.ts`): they key
  on `ingestionMeta.bookId`. A field that changes grouping needs tests in
  `tests/unit/library/library-snapshot.test.ts`.
- **Effective metadata** (`src/ingestion/library/effectiveMetadata.ts`): it
  merges reader overrides over ingest values (it reads
  `ingestionMeta.transcript`). A displayed field needs a case there.
- **Extraction disclosures** (`src/routes/extractionNote.ts`): honesty copy
  for `annotationsDegraded`, `readingOrderUncertainPages` and similar flags,
  pinned by `tests/unit/extraction-note.test.ts`.
- **Markdown export** (`src/portability/markdown.ts`): a human-readable copy
  that is lossy by design and never carries `ingestionMeta`. It needs no
  change.

## Known gaps

Not every existing `ingestionMeta` field has an export/import or reprocess
round-trip test yet (for example `readingOrderUncertainPages` and
`annotationsDegraded`). Backfilling them is separate work. When a field you
touch has a gap, close it with the templates above.

The export/import tests import into a fresh library with every conflict choice
set to skip. What a field does when an incoming article collides with a local
one (the `article-revision` and `article-content-divergence` choices in
`src/portability/conflicts.ts`) is not pinned per field. The field travels
with whichever row the reader keeps.
