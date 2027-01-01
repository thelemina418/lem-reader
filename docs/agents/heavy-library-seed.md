# The heavy-library seed

A deterministic, schema-valid personal library at the scale a long-time reader builds up. Use it to reproduce and measure performance problems that only show on a big, heavily annotated library (spec #100: #101 reader → library navigation, #102 review panel, #103 page-turn lag).

| Piece             | Path                                                | What it does                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Generator         | `tests/fixtures/heavyLibrary.ts`                    | `heavyLibrary(options?)` builds every row in Node and validates each with the app's own Zod schema. Pure data with no browser.                                                                                                                                                                                                                                                                   |
| Seeder            | `tests/e2e/_heavyLibrary.ts`                        | `seedHeavyLibrary(page, options?)` wipes IndexedDB, boots the app, writes the rows in one transaction, and lands on the Library after a full reload.                                                                                                                                                                                                                                             |
| Contract          | `tests/unit/fixtures/heavy-library.test.ts`         | Pins the seed: deterministic, the documented scale, and every highlight resolving to its own passage.                                                                                                                                                                                                                                                                                            |
| Measurement       | `tests/e2e/perf/library-nav.harness.spec.ts`        | The #101 harness (`npm run perf:library-nav`). Copy its recorder for new measurements.                                                                                                                                                                                                                                                                                                           |
| Measurement       | `tests/e2e/perf/review-panel.harness.spec.ts`       | The #102 harness (`npm run perf:review-panel`): Library → Annotations open, and one search keystroke on the settled panel.                                                                                                                                                                                                                                                                       |
| Measurement       | `tests/e2e/perf/page-turn.harness.spec.ts`          | The #103 harness (`npm run perf:page-turn`): forward page turns in the annotated book-length `heavy-000`, paginated then scrolling, at gaps that straddle the 1200 ms position-save debounce. Per turn: keydown → new page visible, the longest overlapping task, and time since the last save; a turn blocked by a task over 100 ms counts as slow.                                             |
| Measurement       | `tests/e2e/perf/selection-start.harness.spec.ts`    | The #177 harness (`npm run perf:selection-start`): starting a new mouse selection while the previous selection toolbar is still up vs after Escape, in a 50-highlight article (paged and scrolling) and in `heavy-000` (scrolling). Per start: main-thread busy time from pointerdown dispatch through the next frame (vsync wait excluded) and React commits. `LEM_PERF_CPU_RATE=4` throttles.  |
| Measurement       | `tests/e2e/perf/chapter-open-turns.harness.spec.ts` | The #204 harness (`npm run perf:chapter-open-turns`): on the heavy seed plus a small EPUB-shaped book (`tests/e2e/_chapterBook.ts`), open a chapter in-app and time the first three turns with no settle wait (immediate and 450 ms gaps). Per sample: open → first page visible, per-turn latency and longest task, `repagination` publications from the DEV trail, and `articles` store reads. |
| Trace attribution | `tests/e2e/perf/trace-attribution.mjs`              | `node tests/e2e/perf/trace-attribution.mjs <trace.json> [--min=50] [--top=15]` lists each long task with its top functions by self and inclusive time.                                                                                                                                                                                                                                           |

## Default scale

`HEAVY_LIBRARY_DEFAULTS`:

- 300 articles. The first 8 (`heavy-000` … `heavy-007`) are book-length: 700 paragraphs, about 300 KB of text each. About 6.8 MB of text in all.
- About 3000 highlights. Half of them are on the book-length articles. Each covers exactly one sentence, and every sentence carries a unique token such as `a12p3s4`.
- About 1200 notes on highlights (40%).
- 400 article notes and 2000 reading sessions.
- Saved reading positions for the first 200 articles.
- Article tags and annotation tags, including a `Margin`/`margin` case pair.

Every option can be overridden, for example `seedHeavyLibrary(page, { articles: 50, highlights: 10_000 })`. The same options always produce byte-identical rows, so numbers compare like-for-like across runs. Building the default library takes about 8 s in Node on a loaded lemcentre, and the seeder caches it per worker.

## Using it in a spec

```ts
import { seedHeavyLibrary } from "../_heavyLibrary";

test("…", async ({ page }) => {
  test.setTimeout(600_000); // seeding + measuring on a loaded box
  const lib = await seedHeavyLibrary(page); // lands on the Library, rows rendered
  await page.goto(`${BASE}/#/article/${lib.articleIds[0]}`); // heavy-000: book-length + annotated
  // #102: await page.goto(`${BASE}/#/review`) and measure the panel instead.
});
```

Put measurement specs under `tests/e2e/perf/`. The functional suites ignore that directory. Name the file `<name>.harness.spec.ts`, add `<name>` to the `testMatch` in `playwright.measurements.config.ts`, and add an `npm run perf:<name>` script. Write results to `.perf-interaction-tmp/<name>.json` (git-ignored), where the three harnesses above write theirs. Keep output out of `.perf-tmp/`, because `budget.compare.ts` merges every JSON file in that directory as a repagination sample.

## Measuring

- Run `uptime` first and record the load average next to every number. The harness records `loadavg` itself. Above about 6, expect inflated numbers.
- The harness runs against the Vite DEV server. React's development build adds a lot of render cost, so a list render that takes 200 ms there takes about 100 ms in production. To get a production number, run `npx vite build --outDir <scratch>/dist`. Then point a temporary Playwright config (the measurements config with its `webServer` replaced by `vite preview --outDir <scratch>/dist --port <p>`) at that build with `LEM_E2E_BASE=http://127.0.0.1:<p>`.
- The Chromium trace is written to `test-results/<name>/trace.json`. Attribute it before you change any code.
