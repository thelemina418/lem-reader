# PDF Calibration — threshold tuning against real PDFs (SC#4b, D11-04/05/06)

The font-size→heading and vertical-gap→paragraph thresholds (and every
detection number in `server/pdfToBlocks.ts`'s `PDF_THRESHOLDS`, plus the
reading-order rebuild's `PDF_READING_ORDER_THRESHOLDS` in
`server/pdfReadingOrder.ts` — ADR 0016) are calibrated against **real
PDFs** before promotion. This document is the
workflow contract: how evidence is derived locally and replayed in CI.

## Why real PDFs stay local (the accepted limitation)

Real articles carry licensing and size constraints, so the corpus lives in
`corpus/pdf/` — **gitignored** (D11-04). What commits is the **derived
evidence** only:

- `tests/unit/server/pdf-calibration/manifest.json` — corpus file list +
  SHA-256 integrity hashes + expected class + producer
- `tests/unit/server/pdf-calibration/ground-truth/*.json` — human-corrected
  block labels for single-column and borderline PDFs
- `tests/unit/server/pdf-calibration/ground-truth/*.order.json` — reading-order
  labels for multi-column PDFs (ADR 0016)
- `tests/unit/server/pdf-calibration/pdf-evidence.json` — the derived
  record: per-file verdicts, agreement numbers, flagged and out-of-sequence
  pages, and the exact threshold snapshot that produced them
  (`PDF_THRESHOLDS`, plus the reading-order numbers under `readingOrder.`)

This mirrors the Phase 3 committed-`calibration/fingerprint.json`
discipline: a recorded artifact is the durable truth; the local corpus is
the re-derivation path. **CI cannot re-derive the numbers** — it replays the
committed record against the bar. That limitation was explicitly accepted
at phase planning.

## The promotion bar (D11-06, amended by ADR 0016)

`validateEvidence` (in `tests/unit/server/pdf-calibration/harness.ts`)
enforces, inside `npm run test` via the always-on `replay.spec.ts`:

1. **Classification correctness, every entry:** single-column, borderline
   and multi-column PDFs → `admitted` (borderline — pull quotes/sidebars —
   is the D11-02 admit-side tuning pressure; columns are read from the
   page's geometry, never refused); scanned → `refused:pdf-scanned` (the
   specific reason).
2. **`anchorRoundTrip: true`, every admitted entry:** the SC#4a selector
   round-trip gate passed on the real PDF inside `ingest`.
3. **Single-column and borderline — agreement ≥ 0.90 and no flagged
   page:** extracted structure vs ground-truth labels
   (`matched-kind / max(labels, blocks)`, ±1 boundary drift), and
   `uncertainPages` empty — the reading-order rebuild must not change how
   these documents read, so none may carry the "may be out of sequence"
   note.
4. **Multi-column — zero silent misorders:** the reading-order labels
   (`<file>.order.json`) are walked through the article's text; every page
   they find out of sequence (`misorderedPages`) must be one of the pages
   the article flags (`uncertainPages`). A page out of order that the
   reader is not told about fails the build.
5. **No placeholders:** results non-empty (refuse-empty — the
   `fingerprint.compare.ts` exit-2 precedent), thresholds present, hashes
   agreeing with the manifest.

### The corpus as derived (2026-12-21)

| File                                         | Class         | Result                                                                                         |
| -------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------- |
| `Lunar Meditation -word.pdf`                 | single-column | admitted, agreement 0.94, no flagged page                                                      |
| `thelemina-resume-latex.pdf`                 | single-column | admitted, agreement 0.92, no flagged page                                                      |
| `wage-labour-capital-1-col.pdf`              | single-column | admitted, agreement 0.94, no flagged page                                                      |
| `TRACE_INSTITUTE_WHITE_PAPER-borderline.pdf` | borderline    | admitted, agreement 0.92, no flagged page                                                      |
| `T.J.CHISUM HX DATA-scanned.pdf`             | scanned       | refused: `pdf-scanned`                                                                         |
| `IDOM 50 editorial.pdf`                      | multi-column  | admitted, 4 pages, none out of sequence                                                        |
| `How to build the organisation - RCI.pdf`    | multi-column  | admitted, 30 pages, none out of sequence                                                       |
| `SR2 Digital.pdf`                            | multi-column  | admitted, 20 pages, none out of sequence; p1 flagged (cover masthead set over its cover lines) |

**Re-derived from the full corpus (#251).** The résumé and the
`wage-labour` book were carried forward from the 2026-08-17 record until
this derive, which re-derived both from the corpus. No entry carries
`carriedForwardFrom` any more. The résumé's page 1 was first flagged
`no-clean-gutter`. Two entries at one employer put four header rows in
step (employer beside dates, title beside place), and full-width bullets
crossed the break between the pairs. `leafChecks` now takes the stepping
rows in runs that nothing crosses, and judges the longest. When every run
is shorter than `interleavedRows`, the page stays confident only if the
text right of the break is right-aligned labels: shorter than
`labelMaxChars`, flush right within `labelFlushEm`, and ragged left by at
least `labelRaggedEm`. A column pair whose gutter is crossed every few
rows is still flagged. The multi-column files' results did not change.

**Labelled, held out of the manifest.** `IDOM 55.pdf` (48-page magazine,
two to three columns, margin captions, pull quotes — one of the three
samples issue #120 names) is 15.8 MB, over the then 10 MB `PDF_MAX_BYTES`
import cap (100 MB since ADR 0028, so it can now be derived): `ingest` refuses it as `pdf-too-large` before reading order is
reached, so the derive cannot record it. Its reading-order labels are
committed (`ground-truth/IDOM 55.pdf.order.json`) and were checked locally
through `pdfToBlocks`: no page out of sequence, none flagged. It caught the
caption-woven-into-column defect the rebuild now handles. It joins the
manifest if the import cap is raised for it.

## Where the corpus lives

The PDFs are kept, by hand, in `corpus/pdf/` at the root of the **main
checkout** on two machines:

- **lemcentre**, the shared Linux development box, where agent sessions run
- **the owner's Mac**

Nowhere else holds them. A fresh clone, CI and the container lane only have
this directory's README. If a copy goes stale, refresh it from the other
machine.

**Worktrees don't inherit it.** The directory is gitignored, so a new git
worktree (a T3 or agent session checkout) starts with only the README, and
the derive looks for the corpus in the worktree it runs from. To derive from
a worktree, link the main checkout's PDFs into it first, from the worktree
root:

```sh
MAIN="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
for f in "$MAIN"/corpus/pdf/*.pdf; do ln -s "$f" corpus/pdf/; done
```

The links are gitignored too. Remove them when you are done:
`find corpus/pdf -type l -delete`. The SHA-256 check in the manifest still
catches a missing or changed file, so a stale copy fails the derive
loudly; it never gets recorded.

If `corpus/pdf/` holds only the README and no copy can be reached, don't
derive. Land the code and its synthetic tests, and say in the PR that the
evidence refresh is waiting for corpus access. Never hand-edit
`pdf-evidence.json` or carry results forward by hand.

## Local derive workflow

1. **Place the corpus.** Put 6–10 real PDFs into `corpus/pdf/` (see
   [Where the corpus lives](#where-the-corpus-lives)) spanning all
   four classes (see that directory's README for composition) with varied
   producers (Word, LaTeX, InDesign/print where available).
2. **Report the classification.** Tell the agent each filename → class (+
   producer if known). The agent computes SHA-256 values and authors
   `manifest.json`.
3. **Draft + correct ground truth.** The agent drafts labels from a first
   extraction; you correct them (see `ground-truth/README.md` for the
   format; ~30–60 min for the corpus). Multi-column PDFs get reading-order
   labels instead, drafted from an independent extractor (poppler
   `pdftotext`) and settled against the page images where it and Lem
   Reader disagree.
4. **Derive.** `npm run calibrate:pdf` — env-gated
   (`PDF_CALIBRATION_DERIVE=1`) so CI never attempts the local-only derive.
   The derive verifies corpus presence + SHA-256 against the manifest
   (refuses on mismatch or absence), runs the real pipeline
   (`ingest({pdf})` → `pdfToBlocks` → the current `PDF_THRESHOLDS`),
   computes agreement and the reading-order check, and writes
   `pdf-evidence.json`.
5. **Review + tune to bar.** If any file misclassifies or any admitted PDF
   lands below 0.90, adjust `PDF_THRESHOLDS` in `server/pdfToBlocks.ts` —
   (or `PDF_READING_ORDER_THRESHOLDS` in `server/pdfReadingOrder.ts`) —
   balanced BOTH directions (a column split where there is none changes a
   single-column document; a missed split reads across columns) — confirm
   `npx vitest run tests/unit/server/pdf-to-blocks.spec.ts
tests/unit/server/pdf-reading-order.spec.ts` stays green (synthetic
   extreme cases must never flip), and re-derive.
6. **Commit derived evidence only** — manifest, ground truth,
   `pdf-evidence.json`, and any `PDF_THRESHOLDS` change. Never the PDFs.

## Heading levels (issue #190)

Agreement matches kind and prefix, never heading level, so a change to how
levels are assigned (`server/pdfHeadingTiers.ts`: font tiers → h2, h3, …,
anchored to the outline where one levels headings) cannot show in
`pdf-evidence.json`. Its evidence is a before/after report instead:

```sh
# after: the change under review (from its checkout)
PDF_HEADING_LEVELS_OUT=/tmp/after.json npm run calibrate:pdf:headings
# before: the base branch in its own worktree, with this report spec,
# the corpus and node_modules borrowed from the checkout above
git worktree add /tmp/keepbook-base origin/main
cp tests/unit/server/pdf-calibration/heading-levels.spec.ts \
  /tmp/keepbook-base/tests/unit/server/pdf-calibration/
rm -rf /tmp/keepbook-base/corpus/pdf
ln -s "$PWD/corpus/pdf" /tmp/keepbook-base/corpus/pdf
ln -s "$PWD/node_modules" /tmp/keepbook-base/node_modules
(cd /tmp/keepbook-base && PDF_HEADING_LEVELS_OUT=/tmp/before.json npm run calibrate:pdf:headings)
git worktree remove --force /tmp/keepbook-base
diff /tmp/before.json /tmp/after.json
```

The report lists the headings of every PDF in `corpus/pdf/` that the
manifest does not class as scanned — including PDFs outside the manifest,
since levels need no ground truth — as `h<level> <title>`.
Paste the diff into the PR. `PDF_HEADING_TIERS` stays outside
`PDF_THRESHOLDS` because it never changes which blocks are headings.

At the 2026-12-20 replay (issue #190) the books and papers recurred at
four or fewer heading sizes and the newspaper (`SR2 Digital.pdf`) at
seven, which set `maxRecurringTiers` at 5: the newspaper's headlines stay
h2, as before.

## CI replay contract

- `replay.spec.ts` runs in the normal vitest `server` project (always-on,
  part of `npm run test`). It loads the committed `manifest.json` +
  `pdf-evidence.json` and runs `validateEvidence` — a regressed threshold
  set, a drifted hash, or a below-bar agreement fails the build.
- **Missing record fails loudly:** if `pdf-evidence.json` is absent the
  spec fails with _"calibration requires the local corpus — see
  docs/pdf-calibration.md"_ — never a silent skip (T-11-15).
- `derive.spec.ts` is the LOCAL-only derive driver, gated by
  `describe.skipIf(process.env.PDF_CALIBRATION_DERIVE !== "1")` — the one
  documented, visible skip in normal runs (the accepted D11-04 CI
  limitation). It runs the corpus verification, the derive, the
  refuse-empty write guard, and the committed write.
- The derive rides vitest (not plain `node`) because vitest owns the repo's
  TS module resolution; exit semantics map to spec pass/fail — "exit 2"-class
  refusals (missing corpus, tampered SHA-256, empty results) are failing
  assertions inside the spec.
