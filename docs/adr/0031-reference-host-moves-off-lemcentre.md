# The reference host moves off Lemcentre to a dedicated machine

ADR 0029 made Lemcentre the reference host for `e2e-reference` and the nightly. Lemcentre is also the owner's main development machine, and every agent session in every project runs on it. While the browser guest (6 vCPU / 12 GiB) is running, it takes about half the machine. Work on the desktop slows down, and the guest's measurements come out invalid whenever the desktop is busy. We decided that the reference moves to a **dedicated, always-on machine** (lemfleet ADR 0018) that does nothing else. Lemcentre goes back to being a development machine. It is still a fleet member, but it no longer produces required checks.

The machine is a mini PC with a Zen 4 8-core / 16-thread CPU (Ryzen 7 8745H(S) class) and 32 GB of RAM. It was chosen for steady sustained clocks under long loads rather than peak speed, and for a BIOS setting that powers it back on after a power cut. Linux stays the only reference platform. Everything in ADR 0029 holds except which machine runs the guest.

## What moves and what doesn't

- **Unchanged:** the guest profile (6 vCPU / 12 GiB, three measurement workers), the image, browser, font and Node pins, the enforced lemfleet revision, the check names, both branch protection layers, and the rule that nothing switches by itself.
- **Re-proven on the new host:** the full acceptance sequence of the [migration spec](../specs/lemcentre-ci-migration.md). That is three consecutive green PR-suite runs and one complete nightly-equivalent run, on a fixed candidate revision, with host load recorded.
- **Re-measured, with the owner's approval:** the performance limits and the contention threshold. Both were measured on Lemcentre's 12-thread host, so neither carries over. Evidence from the two hosts is never combined.

Until the new host passes acceptance, Lemcentre stays the reference. There is never a gap with no producer. Cutover follows the same routing check as #272: confirm that `e2e-reference` comes from the new machine's runner, not from a stale producer with the same name.

## Considered options

- **Keep Lemcentre as the reference** (rejected): nothing needs proving again, but the owner's development machine stays half-occupied by CI, which is the problem that started this.
- **Lower the guest's CPU priority while it runs functional phases** (rejected): the PR suite has calibrated timing checks of its own, so a lower priority would make the required gate flaky.
- **Two identical machines as a reference pool, running the shards in parallel** (deferred): it could cut the roughly two-hour gate to under an hour (#1), but it doubles the cost. One machine is enough to stop the contention. A second identical one can be added later, as its own decision with its own acceptance.
- **Spread the shards across existing fleet machines** (rejected): different machines are different profiles, and their evidence is never combined.

## Consequences

- An outage of the new machine blocks merges, exactly as a Lemcentre outage does now. The [outage runbook](../specs/lemcentre-runner-rollback.md) applies with the host name changed.
- The runner boundary from #277 has to be provisioned on the new machine before any pull-request code runs there: the confined `lemci` account, the root-owned launcher and the host heavy-test lease. Specs named `lemcentre-*` keep their names as history. Their host-specific facts are updated when cutover lands.
- The faster CPU should shorten the gate, but how much is measured during acceptance, not assumed.
