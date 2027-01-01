# Linux is the only reference platform

_Partly superseded by [ADR 0031](0031-reference-host-moves-off-lemcentre.md): the reference moves from Lemcentre to a dedicated machine. Linux stays the only reference platform._

The required browser check, `e2e-reference`, ran on a self-hosted Mac: a laptop that travels, is used for other work, and had to be online for anything to merge. We decided that **Linux is the only reference platform**. The check now runs on Lemcentre, inside a disposable, offline browser guest with pinned browsers, fonts and Node, and the Mac leaves CI for good. The plan behind the move, and how it was accepted, is [the Lemcentre migration spec](../specs/lemcentre-ci-migration.md).

Linux WebKit is not Safari. Evidence about WebKit on a Mac now comes from one place: the `e2e-hosted-macos` job, which runs the PR suite on GitHub-hosted macOS every night, and on demand for any branch. It never blocks a merge.

## Considered options

- **Keep the Mac as a second required producer, or as a standby** (rejected): merges would still depend on a laptop being online, and a standby nobody exercises can't be trusted on the day it is needed.
- **Make hosted macOS the required check** (rejected): shared hosted machines vary too much for the suite's timing checks to block merges. It is good enough to be evidence, and to be a stopgap the owner chooses.
- **Fall back automatically when Lemcentre is down** (rejected): the gate would change what it proves without anyone deciding that it should.

## Consequences

- A Lemcentre outage blocks merges. The normal answer is to repair it. If that will take too long, the owner can switch `e2e-reference` to hosted macOS by hand, following [the outage runbook](../specs/lemcentre-runner-rollback.md). The check is never dropped, and nothing switches by itself.
- The gate takes about two hours, because its three shards run one after another on one machine. That was accepted for the cutover; making it faster is #1.
- A regression that only appears in WebKit on a Mac can merge, and shows up the next morning. Someone has to read the nightly result. Before merging a change to focus, selection, zoom or layout, run `e2e-hosted-macos` on its branch.
- `exhaustive-reference`, the Mac's nightly job, is retired. `nightly-linux` replaces it for exhaustive coverage, calibration and performance.
- The performance budget has limits measured on Lemcentre, and the nightly goes red when a typical time exceeds one. It does not block a merge. Changing a limit needs the owner's approval.
