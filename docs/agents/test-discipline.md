# Test discipline: shared machine

For changes to runner authority, host/guest lease coordination or measurement acceptance, read [ADR 0029](../adr/0029-linux-is-the-only-reference-platform.md) and the [Lemcentre migration spec](../specs/lemcentre-ci-migration.md).

> On the Omarchy/Arch development box: the repo-local Node 22 pin, the runtime
> preflight, the doctor, and the container three-engine lane (WebKit on Linux)
> are documented in [docs/setup.md](../setup.md) (#253).

The reference machine is not dedicated. Lemcentre, which runs these test suites, also runs:

- this repo's self-hosted CI runner (`lemcentre`), executing the PR Playwright suite in a browser guest on every PR and push to `main`, and exhaustive three-engine coverage nightly on the `nightly` ref — dispatched by `nightly.yml` so its conclusions never attach to `main`'s SHA (see `CONTRIBUTING.md`, "CI runners");
- often two to four concurrent T3 Code sessions in this or other repos, plus the user's browser and editor.

Treat machine load as an input to every test decision. The guest uses half of the machine's 12 logical CPUs, so heavy local work slows the gate, and the gate slows you.

**On Lemcentre, agents run targeted specs only, without the heavy-test lease.** Full suites, container three-engine runs, and calibration or performance runs go to CI, or to Lemarchy on demand. Lemarchy never produces a required check.

## Check load before long test commands

Run `uptime` first. A load average above ~6 means contended (the `playwright.config.ts` worker-cap note records this same threshold as "ordinary multi-user load"). Under contention:

- Expect 2–3x inflation on e2e runs and up to 10x on unit tests. Observed 2026-10-09 on the former 10-core Mac: unit suite 25 s quiet vs 290–313 s contended; full e2e budget ≈10 min vs 15–25 min contended.
- Do not read a slow run as a code regression, and do not re-run it hoping for a different number — check `uptime` again instead.
- Prefer `--project=chromium` and single-area specs while contended; the three-engine suite triples the load you add to an already loaded box.

## Targeted local verification; CI owns the full suite

- Single area: `fleet run e2e -- tests/e2e/<area> --project=chromium`
- Single spec: `fleet run e2e -- tests/e2e/<area>/<spec>.spec.ts --project=chromium`
- `fleet run e2e` uses another machine when one is free, and otherwise runs the specs here and says so ([setup](../setup.md#targeted-browser-specs-fleet-run-e2e)). Always name the engine. If `fleet` isn't installed, use `npx playwright test` with the same arguments. Its results are never check, acceptance or performance evidence.
- Unit: `npm run test:unit -- --run tests/unit/<area>` (whole suite baseline ≈25 s; minutes-long means contention — see above)
- Use affected specs locally; for layout, focus, selection, zoom, and reflow changes cover all three engines, leaving WebKit to CI when you are on Lemcentre and no fleet machine is free. CI supplies full functional-suite evidence. Run a local full suite only to investigate a suite-wide failure or when CI evidence is unavailable and comprehensive verification is needed.
- Calibration and performance sampling use separate commands (`npm run calibrate`, `npm run perf`). Run them for measurement/pagination/font changes; nightly CI runs both (`nightly-linux`). `npm run perf` measures a production bundle (`vite build --mode perf`), not the dev server, and each cold sample is a real page reload. On Linux it exits 1 when a cell's median exceeds `tests/e2e/perf/budget.json`; those limits were measured in Lemcentre's test VM, so a failure on another or a busy machine may not be a regression.
- Large-library performance (spec #100): seed the deterministic heavy library and measure in Chromium. `npm run perf:library-nav` (report-only, not in CI) measures reader → library navigation; `npm run perf:review-panel` (report-only) measures opening the Annotations destination and a search keystroke on it; `npm run perf:page-turn` (report-only) measures page-turn latency in the annotated book-length article, paginated and scrolling; `npm run perf:selection-start` (report-only, #177) measures starting a pointer selection with the previous selection toolbar still up vs closed; `npm run perf:toc-panel` (report-only, #182) measures Contents panel open, entry jump and panel scroll on a synthetic 1,000-entry work (`LEM_PERF_BASE` measures a production build served by `vite preview`). `npm run perf:chapter-open-turns` (report-only, #204) opens a book chapter and times the first three page turns with no settle wait, and counts spurious repaginations and whole-library article reads. Seed, trace attribution, and how to add a measurement: [heavy-library-seed.md](heavy-library-seed.md).

Cap test-command timeouts at 15 minutes. A run that outlives the documented budget signals contention, machine sleep, or a hang; investigate (`uptime`, `ps`) rather than wait out a larger timeout.

## Unit suite on a loaded box

Same threshold: **load ≈6** (`uptime`), the worker cap's "loaded" point — the box counts as loaded when either the 1- or the 5-minute average is at or above 6. On lemcentre (12 cores) that is 3 unit workers instead of Vitest's default 11.

- Above it, run targeted unit files — `npm run test:unit -- --run <path>` — not the full suite.
- A unit failure that passes on a targeted rerun is contention, not regression — but only after `uptime` confirms the box was loaded. A failure that reproduces on a quiet targeted rerun is real.
- The full suite is _survivable_ under load (#135): `vitest.config.ts` caps workers from load average at startup (`vitest.workers.ts`, sharing `playwright.workers.ts`'s thresholds: quiet < 3 → cores − 1, moderate < 6 → cores/2, loaded → cores/4, min 2, never above cores − 1), Vitest's per-test timeout is 15 s, and Testing Library's `findBy*`/`waitFor` wait is 3 s (`tests/setup.ts`). That is a safety net, not permission: targeted runs stay the default when the box is busy. An explicit `--maxWorkers`, `--pool`, `--no-file-parallelism` or `VITEST_MAX_WORKERS` bypasses the cap.

## CI owns full-suite evidence when a PR is open

The `e2e-reference` CI jobs run the PR functional suite on this same box for every PR. With a PR open, check `gh run list` before launching a local full suite: if CI is mid-run, a local full run doubles the contention for both and duplicates evidence. Keep local runs targeted and let the gate gather the full-suite result.

## Firefox launch on macOS 27

The pinned Playwright Firefox build still looks up the installed Firefox's
app-data directory even with a temporary profile. macOS 27 can deny access to
that directory, causing launch to hang before any test reaches the app
([upstream report](https://github.com/microsoft/playwright/issues/42768)).
`playwright.config.ts` gives Firefox alone a disposable CoreFoundation home
under the system temporary directory via `CFFIXED_USER_HOME`. The browser
binary, sandbox, profile isolation, and assertions remain unchanged. Remove
this compatibility override after the pinned build includes and verifies the
upstream fix (reported for Firefox 158).

## PR coverage and exhaustive coverage

`npm run test:e2e:pr` retains all functional cases in Chromium and defaults every spec to Firefox/WebKit as well. Reviewed application-state/API opt-outs and their rationale live in `tests/e2e/pr-coverage.json`. Keep specs with selection, focus, geometry, zoom, accessibility, download, or restoration assertions on all engines. New specs default to all engines; narrowing requires inspecting the entire file.

### Phone/touch lane

The `mobile-chromium` project (issue #165) is a Pixel 7 profile, with `isMobile` and `hasTouch` set on the Chromium engine. It runs **only** the specs under `tests/e2e/mobile/`, and the three desktop projects ignore that directory. It adds a few cases to the PR gate, not a fourth full suite. `npm run test:e2e:coverage` fails if the scope widens in either configuration, for example when the phone project discovers a desktop spec or a desktop project discovers a phone spec. Put a mobile behaviour regression, such as the cold open in #35, in `tests/e2e/mobile/` so it runs under this profile. Drive gestures with real touch input through CDP `Input.dispatchTouchEvent`, not synthetic DOM events. In this emulation, `Input.synthesizeScrollGesture` does not scroll the page, so use a touch drag instead. Run it locally with `npx playwright test --project=mobile-chromium`.

The lane runs in the existing `e2e-reference` job and in the nightly/exhaustive runs, because both run every configured project. It needs no new runner and changes no routing, so the [Lemcentre migration plan](../specs/lemcentre-ci-migration.md) is unaffected. The same-revision shadow comparison (`compare-shadow.mjs`) compares each project both producers report, so the phone project is compared like any other. The nightly comparison checks only the frozen `chromium`/`firefox`/`webkit` set. The PR suite for acceptance therefore includes this project, and any change to the lane before acceptance must land before the candidate revision is fixed.

A test that asserts a wall-clock budget on the page's main thread (a longtask or duration limit) carries the `@timing` tag. `npm run test:e2e` and `npm run test:e2e:pr` (`scripts/e2e-passes.mjs`) run every other test in parallel first. It then runs the `@timing` tests one at a time and merges both reports into the one JSON report callers read, so other workers cannot eat the budget. Run alone, the giant-article longtask check measured 180–215 ms. Beside heavy specs it measured 261–484 ms against its budget, then 250 ms (lem-reader #2, attempt 4). Never tag a test `@timing` to hide a flake. The tag is for checks whose own assertion is a time budget. The `@timing` checks today: the longtask smoke and giant-article budgets (`tests/e2e/measurement/longtask-smoke.spec.ts`, 150 ms and 300 ms per long task; the second was 250 ms until #284) and the Contents panel budget (`tests/e2e/toc/toc-panel-budget.spec.ts`, owner-approved in #182: on a 1,000-entry work, unthrottled, in both modes, open to focused current entry < 100 ms, entry jump settled < 200 ms, and no long task over 50 ms while the panel scrolls). Adding or changing one is a budget change: it needs the owner's approval ([Lemcentre migration plan](../specs/lemcentre-ci-migration.md)).

`npm run test:e2e:coverage` verifies discovery against the exhaustive configuration: every Chromium case must remain, and secondary-engine omissions must match reviewed files exactly. CI runs this check before browser execution. `npm run test:e2e` remains the exhaustive three-engine functional command for nightly/manual/release verification. CI uploads `.test-reports/functional.json` on success and failure so subsequent work can rank cases by duration. Compare timings on the same hardware and record machine load. `scripts/summarize-e2e.mjs` reports first-attempt and retry worker time separately — read flake retries as contention evidence, not suite cost. It also rolls outcomes up PER ENGINE (issue #254): unexpected/flaky/interrupted counts and actionable failure details per project, plus launch-failure classification, so one engine's passes cannot conceal another engine's failures.

The PR gate's shards, `factory-validation` and `nightly-linux` all wait for
the one `lemcentre` runner, so they run one at a time. A manual dispatch joins
that queue and delays the next PR gate.

## Heavy-test lease

CI's guests and local heavy commands share one machine. The heavy-test lease
(issue #255) keeps them from overlapping: on Lemcentre the CI launcher takes
it before it starts a guest. Targeted specs don't need it. For the rare heavy
command the owner asks for on a shared machine:

- `npm run lease:status` (or `node scripts/heavy-lease.mjs status`) prints
  lease ownership **and this host's identity + load average** — read it
  before interpreting any timing, so one machine's load is never mistaken
  for another's.
- Wrap heavy commands: `node scripts/heavy-lease.mjs run --owner
"<you>@<host>:<purpose>" -- npx playwright test tests/e2e/pagination
--project=chromium`. The wrapper acquires, runs, and releases on exit and
  on SIGINT/SIGTERM/SIGHUP. The command gets a dedicated macOS/Linux process
  group: signals reach its descendants too, and ownership stays held until
  that group has stopped (with a 5-second grace before SIGKILL on interruption).
  Commands must not daemonize/detach work outside that group. A contender exits
  3 naming the holder instead of doubling the load (add `--wait-seconds N` to queue behind a finishing
  holder instead of failing fast — CI's steps do; a spent-and-expired wait exits 5, the
  distinct visible admission-timeout code from issue #280). The lease file lives in
  the per-user cache dir (`~/Library/Caches/lem-reader/` on macOS), shared
  across checkouts. On Lemcentre, once the host-owned shared dir is provisioned
  (`provision.sh lease`), every local heavy command defaults to the ONE shared
  lease file the factory plane also acquires — see
  docs/specs/lemcentre-host-lease.md.
- Use `run`, not a separate acquire/release shell sequence: standalone
  `acquire` is rejected because its PID would exit before the protected work
  starts. `run` cleans up only its own acquisition token; `release --force`
  is reserved for deliberate manual removal and terminates no processes.
- Stale owners recover automatically: a dead same-host pid **with no remaining
  command process group**, an expired foreign-host holder, or a corrupt file.
  A LIVE same-host owner/workload stays held even past its TTL — expiry bounds
  unreachable owners, not visible ones. Acquire/recovery/release serialize
  their metadata mutations; a stale read can never overwrite a new holder.
- The deliberate override (`run --override`) replaces a live holder and
  records the supersession in the lease; use it when the holder is known
  wedged, and say so in the session log.
- Contention and override never kill or preempt another session. An interrupted
  `run` cleans up only its own process group. Targeted lightweight work (unit
  tests, lint, single specs that are not heavy) stays possible beside a holder.
  CI's launchers hold the lease while a guest runs
  ([lemcentre-host-lease.md](../specs/lemcentre-host-lease.md)).

The initial opt-outs remove 72 secondary-engine executions (2,424 exhaustive cases → 2,352 PR cases); the round-2 duration-evidence audit adds `library/browse-open.spec.ts` (82 executions total → 2,342 PR cases) and retained every other expensive spec as correctly conservative (see testing-coverage.md, "Classification round 2"). This conservative pass is not expected to achieve the under-ten-minute goal by itself; use duration evidence to prioritize further classification and readiness improvements. The pagination family's shared settle sleeps are replaced by the observable readiness helpers in `tests/e2e/pagination/_harness.ts` (see testing-coverage.md, "Observable readiness") — new pagination specs should use them instead of fixed settle waits.

The functional suites' worker count is load-aware (`playwright.workers.ts`):
a loaded box keeps the 13-10 three-worker starvation cap, bounded by cores/2
on smaller machines, while a genuinely quiet window (both 1- and 5-minute
load averages under 3 at startup) runs cores/2 capped at 5 — the pre-cap
default. `--workers=N` overrides it for one-off runs. The measurement
harnesses pin `workers: 3` so calibration and perf comparisons stay
like-for-like regardless of box load, and CI pins the hosted `e2e` matrix
jobs to `--workers=3` so hosted evidence runs keep their pre-#185 shape.

The complete spec map and matrix decisions are in [testing-coverage.md](../testing-coverage.md). Rank uploaded reports with `node scripts/summarize-e2e.mjs <report.json>`; summed worker durations include retries and are distinct from wall time.

## Pagination event trail (opt-in diagnostics)

When a pagination/keyboard assertion fails, evidence beats theorizing. The DEV-only event trail (`src/reader/paginationTrail.ts`) records an ordered, bounded, content-free event history — turn receipt, publication/scope changes, canonical anchor movement, overflow check/correction — with per-event identity (`articleId`, `publicationSeq`, `turnSeq`) and cause. It is opt-in (`?lemPaginationTrail=1` or localStorage `lem.paginationTrail=1`), records nothing in production builds, and never carries article text or notes. Its snapshot states when it is NOT recording, so an empty trail is absence of instrumentation, never proof an event did not happen.

Specs enable it before navigation and attach it to failure artifacts through the shared helpers in `tests/e2e/pagination/_harness.ts` (`enablePaginationTrail`, `readPaginationTrail`, `attachPaginationTrail` — see `diagnostic-trail.spec.ts` for the usage pattern). A manual page refresh with the flag in the URL shows the same evidence in the console: `__lemPaginationTrail()`.

## Going to an address and reloading it

Use `gotoThenReload(page, url)` from `tests/e2e/_navigation.ts`, not `page.goto(url)` directly followed by `page.reload()`; lint rejects the pair. When only the `#/…` part changes, Playwright's Firefox can reload before the browser has recorded the new address, and the test lands on the previous page (#281).

## Diagnosing failures

CI-repair and debug sessions on pagination/reflow bugs start from a red-capable feedback loop, not a theory: if your harness provides a `diagnosing-bugs` skill, use it — its phases (reproduce/minimise → ranked falsifiable hypotheses → one probe per prediction) are the discipline; the trail above is the instrumentation layer it consumes. Do not rerun full reference suites per hypothesis — use a targeted spec (`--project=chromium`) against the same seam. Reports distinguish **observations** (what the loop showed), **unverified hypotheses** (ranked, with predictions), and **demonstrated causes** (the hypothesis whose prediction the loop confirmed).
