# Contributing to Keepbook

Thanks for taking the time to improve Keepbook. Accessibility, predictable behavior, and honest failure handling are product requirements here—not cleanup work for later.

## Before you start

- Search [existing issues](https://github.com/thelemina418/lem-reader/issues) before opening a duplicate.
- For a bug, include the browser, viewport or zoom level, input format, and a minimal reproduction when possible.
- For a substantial feature or a change to the canonical document model, open an idea first so scope and accessibility tradeoffs can be discussed.
- Report vulnerabilities privately according to [SECURITY.md](SECURITY.md).

## Local setup

Use Node.js 22 LTS and npm.

```bash
git clone https://github.com/thelemina418/lem-reader.git
cd lem-reader
npm ci
npm run dev
```

Create a focused branch, keep changes scoped, and add or update tests with behavioral changes.

## Quality checks

Run the checks relevant to your change before opening a pull request:

```bash
npm run lint           # ESLint + the no-dangerouslySetInnerHTML gate
npm run format:check
npm run typecheck
npm run test:unit -- --run
npm run build
```

CI runs these same checks plus the PR Playwright suite on every pull request (all functional cases in Chromium, with browser contracts also in Firefox/WebKit). Hosted browser coverage (Linux and macOS), the exhaustive three-engine suite on Lemcentre, and the calibration/performance harnesses run nightly, and on manual dispatch, on the `nightly` ref — never on `main`, so their (non-gating) check conclusions never attach to `main`'s SHA (issue #226: `main`'s check-run surface is exactly the blocking gates). The scheduled `nightly.yml` workflow advances `nightly` to `main`'s HEAD plus an empty commit and dispatches `evidence.yml` against it. The nightly goes red when a measured median exceeds the performance budget (`tests/e2e/perf/budget.json`). For pagination, measurement, or font changes, run `npm run calibrate` and `npm run perf` before merging. Pagination, selection, focus, zoom, reflow, or responsive UI changes should run affected Playwright specs in all three engines locally; CI owns full-suite evidence. `npm test` runs unit and functional browser tests.

On a Linux development machine, three-engine (WebKit-inclusive) functional runs go through the container lane, and the Node 22 runtime is enforced by a preflight: see [docs/setup.md](docs/setup.md) for the full local-setup contract (#253).

## CI runners

The blocking browser gate, `e2e-reference`, runs on `lemcentre`, a self-hosted Linux machine and the only reference platform ([ADR 0029](docs/adr/0029-linux-is-the-only-reference-platform.md)). The suite runs inside a disposable, offline guest with pinned browsers, fonts and Node, so repository code never runs on the host itself ([boundary spec](docs/specs/lemcentre-runner-boundary.md), runbook in [`ops/lemcentre-runner/`](ops/lemcentre-runner/README.md)).

The suite runs as three shards, one after another, and the `e2e-reference` job passes only when all three are green and their reports add up to the whole suite. Expect about two hours. `factory-validation` and the nightly run share the same machine, so jobs queue behind each other.

GitHub-hosted macOS runs the same suite nightly as `e2e-hosted-macos`. It is evidence, never a required check. Run it for one branch with:

```bash
gh workflow run e2e-hosted-macos.yml --ref <branch>
```

### Runner health check

```bash
gh api repos/thelemina418/lem-reader/actions/runners --jq '.runners[] | {id, name, status, labels: [.labels[].name]}'
```

Healthy means `lemcentre` is listed with `status: "online"` and the `lemcentre` label.

### Recognizing an offline-queued job

If `e2e-reference` shards sit in **Queued**, check whether `lemcentre` is busy (another job is ahead of yours) or offline. Offline jobs are held by design and start when the runner reconnects. Do not widen `runs-on` or drop the check to unblock a merge; repair and the owner-only alternative are in the [outage runbook](docs/specs/lemcentre-runner-rollback.md).

## Project guardrails

- Preserve semantic HTML and keep DOM reading order equal to document order.
- Keep paginated and scrolling modes available.
- Store durable locations and annotations as normalized source offsets—not page numbers, DOM nodes, or component paths.
- Sanitize at ingestion and render canonical blocks through React. Do not introduce `dangerouslySetInnerHTML`.
- Do not silently drop unsupported content or silently reattach an uncertain annotation.
- Honor visible focus, keyboard operation, browser zoom and reflow, and reduced-motion preferences.
- Keep user data local-first and maintain explicit migrations for persisted schema changes.
- When two surfaces intentionally compose the same reader copy (today the article view and the Add dialog's saved-result card), keep the small render clones beside their own dialog grammar; promote to a shared component only when a third surface appears.

## Pull requests

A useful pull request explains the user-facing problem, the chosen approach, accessibility or security implications, and how the change was verified. Screenshots are helpful for visible changes; include narrow-width and high-zoom evidence when relevant.

By contributing, you agree that your contribution will be licensed under the project's [MIT License](LICENSE).
