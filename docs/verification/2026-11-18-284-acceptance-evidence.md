# Migration acceptance evidence — issue #284 (spec #305, steps 4–5)

> **Status: RECORD (auto-collected at 2026-12-01T00:03:19.852Z).** Sections marked
> COLLECTED are facts read read-only from git/GitHub at collection time;
> UNCOLLECTED means not collected — never guessed. This record alone is NOT
> acceptance: acceptance is the owner's explicit decision in §6, requested
> per `docs/specs/lemcentre-acceptance.md`.

## 1. Freeze identity (the candidate revision and its immutable identities)

| item                                      | value                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| repository                                | thelemina418/lem-reader                                                                                                                                                                                                                                                                              |
| candidate SHA                             | `103b99b6b32b7feb1276b7fe34933e8abc8f0b52` (argument `103b99b6b32b7feb1276b7fe34933e8abc8f0b52`)                                                                                                                                                                                                     |
| candidate tree                            | `2c5f5a0a27ebf9c04dda572fdcca6287f21eea12`                                                                                                                                                                                                                                                           |
| environment pin (recorded at candidate)   | native-qemu-vm · ubuntu-24.04-noble · 6 vCPU / 12 GiB · NIC none · Node 22.23.4 · Playwright 1.61.1 · browsers {"chromium":"1228","firefox":"1532","webkit":"2311"} · 3 measurement workers (source: ops/lemcentre-runner/browser-guest/environment-pin.json @ 103b99b6b32b (git blob 2ae1044cbdfa)) |
| enforced lemfleet revision (at candidate) | `75c383ebc6c225674cfc0f6c2c48a52cc320f72f`                                                                                                                                                                                                                                                           |
| budget identity                           | `tests/e2e/perf/budget.json` → git blob `a7e07356f512462f89f2964241de48ada140b60f` @ candidate                                                                                                                                                                                                       |
| calibration identity                      | `calibration/fingerprint.json` → git blob `0e2a5431e2fe82cce5bc48a4f27e66aadfde4a0d` @ candidate                                                                                                                                                                                                     |
| contention-threshold identity             | `ops/lemcentre-runner/contention-threshold.json` → git blob `15455ace3b4cb5ea77ed791ba00a72ade6b408c7` @ candidate                                                                                                                                                                                   |

Any change to the pin, the baselines or the threshold is a profile change:
it requires explicit owner approval and **restarts the acceptance sequence**
([lemcentre-ci-migration.md](../specs/lemcentre-ci-migration.md) §Browser contracts and performance).

## 2. Three consecutive full PR-suite runs (the candidate SHA)

Rule (as implemented by `acceptance-collect.mjs`): per check, the ordered
timeline of FULL suite executions on the candidate SHA — every check run
expanded with its workflow-run attempts, so re-run attempts are never
masked — must end in three consecutive `success` conclusions. Anything
else (failure, cancelled, timed_out, not-yet-concluded) interrupts the
window. Entries before the window are history, disclosed below.

### e2e-reference — Mac lem-reference (AUTHORITATIVE producer) (ci.yml)

**Verdict: SATISFIED (3 consecutive successes)**

| #   | started              | run                                                                                    | attempt | conclusion | counted |
| --- | -------------------- | -------------------------------------------------------------------------------------- | ------- | ---------- | ------- |
| 1   | 2026-11-30T16:26:58Z | [run 46462000706](https://github.com/thelemina418/lem-reader/actions/runs/46462000706) | 1       | success    | yes     |
| 2   | 2026-11-30T17:32:39Z | [run 46462000706](https://github.com/thelemina418/lem-reader/actions/runs/46462000706) | 2       | success    | yes     |
| 3   | 2026-11-30T18:56:15Z | [run 46462000706](https://github.com/thelemina418/lem-reader/actions/runs/46462000706) | 3       | success    | yes     |

- the trailing 3 suite executions on this check are all successful (started 2026-11-30T16:26:58Z → 2026-11-30T18:56:15Z)

Per-engine outcomes of the counted runs (from the uploaded JSON reports):

- run 46462000706 attempt 1: **UNCOLLECTED — per-engine report unreachable (artifact playwright-artifacts-reference on run 46462000706 was uploaded by another attempt (2026-11-30T19:38:25Z); this attempt's report was replaced)**
- run 46462000706 attempt 2: **UNCOLLECTED — per-engine report unreachable (artifact playwright-artifacts-reference on run 46462000706 was uploaded by another attempt (2026-11-30T19:38:25Z); this attempt's report was replaced)**
- run 46462000706 attempt 3:

  | engine   | outcome                      |
  | -------- | ---------------------------- |
  | chromium | 1255✓ / 0✗ / 0flake / 4skip  |
  | firefox  | 1211✓ / 0✗ / 0flake / 6skip  |
  | webkit   | 1206✓ / 0✗ / 0flake / 11skip |

### e2e-linux-shadow — Lemcentre browser guest (shadow producer) (e2e-linux-shadow.yml)

**Verdict: SATISFIED (3 consecutive successes)**

| #   | started              | run                                                                                    | attempt | conclusion | counted |
| --- | -------------------- | -------------------------------------------------------------------------------------- | ------- | ---------- | ------- |
| 1   | 2026-11-30T16:28:35Z | [run 46462307066](https://github.com/thelemina418/lem-reader/actions/runs/46462307066) | 1       | success    | yes     |
| 2   | 2026-11-30T18:46:06Z | [run 46487899595](https://github.com/thelemina418/lem-reader/actions/runs/46487899595) | 1       | success    | yes     |
| 3   | 2026-11-30T20:41:35Z | [run 46508820513](https://github.com/thelemina418/lem-reader/actions/runs/46508820513) | 1       | success    | yes     |

- the trailing 3 suite executions on this check are all successful (started 2026-11-30T16:28:35Z → 2026-11-30T20:41:35Z)

Per-engine outcomes of the counted runs (from the uploaded JSON reports):

- run 46462307066 attempt 1:

  | engine   | outcome                      |
  | -------- | ---------------------------- |
  | chromium | 1255✓ / 0✗ / 0flake / 4skip  |
  | firefox  | 1211✓ / 0✗ / 0flake / 6skip  |
  | webkit   | 1203✓ / 0✗ / 3flake / 11skip |

- run 46487899595 attempt 1:

  | engine   | outcome                      |
  | -------- | ---------------------------- |
  | chromium | 1254✓ / 0✗ / 1flake / 4skip  |
  | firefox  | 1211✓ / 0✗ / 0flake / 6skip  |
  | webkit   | 1205✓ / 0✗ / 1flake / 11skip |

- run 46508820513 attempt 1:

  | engine   | outcome                      |
  | -------- | ---------------------------- |
  | chromium | 1255✓ / 0✗ / 0flake / 4skip  |
  | firefox  | 1209✓ / 0✗ / 2flake / 6skip  |
  | webkit   | 1202✓ / 0✗ / 4flake / 11skip |

## 3. Nightly-equivalent run (the `nightly` ref)

Revision identity: the nightly ref points at f40bb63a2ccb which carries the same tree as the candidate (2c5f5a0a27eb) — the nightly chain spoke on this revision

Run: nightly-linux-shadow — [run](https://github.com/thelemina418/lem-reader/actions/runs/46524742868/job/142222660491) conclusion `success`

**Acceptance grade: acceptance-grade**

- green conclusion with verified evidence: all phases exit 0, no contention invalidation, three engines with zero unexpected outcomes, host load recorded

Phase verdicts (verdicts/phases-contention.json — the lane-annotated copy; the guest's own verdicts/phases.json is uploaded byte-faithful beside it):

| phase       | exit | per-engine                         | contention |
| ----------- | ---- | ---------------------------------- | ---------- |
| functional  | 0    | chromium: 0, firefox: 0, webkit: 0 | —          |
| calibration | 0    | —                                  | —          |
| performance | 0    | —                                  | —          |

Per-engine exhaustive results:

| engine   | outcome                      |
| -------- | ---------------------------- |
| chromium | 1255✓ / 0✗ / 0flake / 4skip  |
| firefox  | 1250✓ / 0✗ / 1flake / 8skip  |
| webkit   | 1246✓ / 0✗ / 0flake / 13skip |

Host load at each phase's lease acquisition (identity/host-load.json):

| phase       | loadavg 1m / 5m / 15m | lease owner                              |
| ----------- | --------------------- | ---------------------------------------- |
| functional  | 0.31 / 1.94 / 3.52    | browser-nightly/f40bb63a2ccb/functional  |
| calibration | 1.22 / 2.5 / 4.08     | browser-nightly/f40bb63a2ccb/calibration |
| performance | 1.12 / 1.92 / 3.22    | browser-nightly/f40bb63a2ccb/performance |

Contention verdict (verdicts/contention.json): measurementInvalid = `false`, threshold loadavg1m > 6 (/var/lib/lem-ci/runner-work/lem-reader/lem-reader/ops/lemcentre-runner/contention-threshold.json).

## 4. Environment identity (receipts)

The pinned identity files are recorded in §1. The receipt each run actually
verified against the enforced pin is rendered in that run's step summary
(follow the run links in §2/§3): a green lane conclusion entails the
receipt-vs-pin pre-step passed (a mismatch is exit 33, honest red). The
receipt's recorded base-image digest is owner evidence:

<!-- OWNER:receipt:start -->

Collected 2026-11-30 (attempt 7, candidate `103b99b6b32b`). The host copy of the receipt that every counted Linux run reads, `/usr/local/libexec/factory-ci/browser-guest-env.json`, is root:root 0644, written 2026-11-26 10:48 CST, file sha256 `66fcef56c5ea95c35799cf63c0395daf861306f2ebb9216654dc12cca9bee678`.

- Base image source: `https://cloud-images.ubuntu.com/releases/noble/release-20261017/ubuntu-24.04-server-cloudimg-amd64.img`, plus the browser-payloads manifest sha256 `8c56a741224cd13c10bd998ab5b2969b49dbc90e1e3b3c6fa15bd79c88523ebc`.
- Image digest: `758af7bb76af55629435cd264f106d0a9cc9656083f2734ae289ee0555691d9d`.
- Guest: native QEMU VM, ubuntu-24.04-noble, 6 vCPU / 12 GiB, no NIC, no host filesystem mounts, no Docker socket, no nested container runtime, a disposable overlay per boot.
- Toolchain: Node 22.23.4, Playwright 1.61.1, chromium/1228, firefox/1532, webkit/2311. OS dependencies: 446 packages, sha256 `57461a32…4008e5`. 3 measurement workers.
- Provisioned by lemfleet `75c383ebc6c2`, which matches the enforced pin, at 2026-11-26T16:47:56Z.

Receipt-vs-pin verdict: each shard of each counted run logged `environment receipt matches the pin (node 22.23.4, playwright 1.61.1, browsers chromium/1228 firefox/1532 webkit/2311, lemfleet @75c383ebc6c2)`. That is 3 shards in each of [46462307066](https://github.com/thelemina418/lem-reader/actions/runs/46462307066), [46487899595](https://github.com/thelemina418/lem-reader/actions/runs/46487899595) and [46508820513](https://github.com/thelemina418/lem-reader/actions/runs/46508820513), plus nightly [46524742868](https://github.com/thelemina418/lem-reader/actions/runs/46524742868). The rendered receipt is in each run's step summary.
<!-- OWNER:receipt:end -->

## 5. Lifecycle / security / coordination / recovery proofs

- boundary-probe run: [run](https://github.com/thelemina418/lem-reader/actions/runs/45862219477) — conclusion `success` (2026-11-26T16:49:11Z)
- enforcement verification: run `node ops/lemcentre-runner/verify-enforcement.mjs --json <path>` (pre-cutover mode) and attach the JSON output — its shape is `{when, repo, expectLinux, mode, layers, mapping, findings, passed}` (exit 0 = both enforcement layers hold).
- recovery drill + desired state: `sudo bash ops/lemcentre-runner/verify-recovery.sh` receipt (exit 0) and the lemfleet recovery-drill summary (lemfleet#24).

<!-- OWNER:isolation:start -->

`sudo bash ops/lemcentre-runner/verify-boundary.sh` was run after the acceptance window (2026-11-30, against the #110 install deployed that day). Result: **0 failing checks, BOUNDARY VERIFICATION PASSED**.

- The driver plane runs as lemci.
- The spool is 0700.
- The driver consumer and the inner wrapper are root-owned 0755 and match the reviewed source.
- The hostile `boundary-probe.sh`, run as lemci, passed.
- systemd exposure for `lemcentre-runner.service` is 4.8 (OK).

A pre-window run (10:08 CST, before the #110 deploy) also passed. The latest `boundary-probe` workflow run is linked above.

Review note: routing and the trusted control plane did not change during the window. #110's deploy finished before the freeze; the pin is still `75c383eb…` and the installed files match `main` `3adde5bc`. The counted runs reached the guest only through the trusted launchers. Each run's receipt-vs-pin pre-step passed, as recorded in the receipt section.
<!-- OWNER:isolation:end -->

<!-- OWNER:artifact-safety:start -->

Every counted Linux run used the bounded bundle transport, and every bundle was verified before upload:

| run                                                                                        | bundles verified | per-bundle (files, bytes, sha256 prefix)                                  |
| ------------------------------------------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------- |
| [46462307066](https://github.com/thelemina418/lem-reader/actions/runs/46462307066)         | 3/3 shards       | 14, 8816640, `e1bb01d2`; 15, 2805760, `391d352f`; 8, 2160640, `076e3248`  |
| [46487899595](https://github.com/thelemina418/lem-reader/actions/runs/46487899595)         | 3/3 shards       | 10, 5007360, `85564a58`; 17, 3983360, `70e6b22e`; 8, 2160640, `b2582519`  |
| [46508820513](https://github.com/thelemina418/lem-reader/actions/runs/46508820513)         | 3/3 shards       | 12, 4945920, `736b085e`; 15, 2805760, `615b92fe`; 15, 4956160, `07bc46a7` |
| nightly [46524742868](https://github.com/thelemina418/lem-reader/actions/runs/46524742868) | evidence bundle  | 11, 5150720, `954f737e`                                                   |

Review note: no bundle was refused or truncated. The per-engine reports the collector read (§2/§3) came from these verified uploads. No artifact was taken from the guest any other way.
<!-- OWNER:artifact-safety:end -->

<!-- OWNER:lease-review:start -->

- **Nightly:** §3 records the host load and lease owner at each phase's lease acquisition (`browser-nightly/f40bb63a2ccb/{functional,calibration,performance}`). 1-minute load stayed between 0.31 and 1.22, against the contention threshold of > 6, and `measurementInvalid = false`.
- **Independent load sampling during the nightly** (2026-11-30 22:12–23:48 UTC, 97 samples): the only heavy process was the guest's `qemu-system-x86`. There was no uncoordinated interactive heavy work; host load peaked around 5.7 while the guest ran its 6-vCPU phases.
- **PR suite:** lemcentre has one runner, so the three Linux runs and the nightly ran strictly one after another. Each shadow run took the host lease inside the trusted launcher; none reported exit 6 (admission refused).
- **Host journal (unit lane):** `factory-validate-inner: heavy-test lease acquired` with owner `factory-validation/103b99b6…`, 10:27:04 CST, load 0.26 / 0.31 / 0.27. That was before the browser runs; the `factory-validation` check on the candidate concluded `success`.

Review note: no lease was contended, stale or broken during the counted window, and no measurement phase was contention-invalidated.
<!-- OWNER:lease-review:end -->

<!-- OWNER:lifecycle:start -->

Cancellation of both kinds of lane was proven live on lemcentre before the freeze:

- **Browser lanes (#108).** Run [46349393800](https://github.com/thelemina418/lem-reader/actions/runs/46349393800) was cancelled about 90 s after its claim.
  - Within about 1 s, the job log shows `browser-suite: interrupted; cancellation requested (exit 5)`.
  - Within about 2 s: `.cancel` written, the claim replaced by `{"exit": 5}`, qemu gone, heavy-test lease released.
  - The runner did not have to terminate an orphan launcher.
  - Evidence: [#2 comment](https://github.com/thelemina418/lem-reader/issues/2#issuecomment-7268535968).
- **Unit lane, `factory-validation` (#109, fixed by #110 and deployed with `provision.sh launcher` from `main` `3adde5bc`).** Run 46443704402 was cancelled at 16:10:24.1 UTC.
  - 16:10:25.7: the wrapper logged `cancellation requested`.
  - By 16:10:26.8: `.cancel` written, and the harness and qemu were stopped.
  - By 16:10:27.9: `{"exit": 5}` written and the lease released.
  - The receipt shows `qemu_reaped`, `driver_reaped` and `runtime_removed` all true.
  - No orphan was terminated, and the 16:25:29 sweep left the spool empty.
  - Evidence: [#109 comment](https://github.com/thelemina418/lem-reader/issues/109#issuecomment-7284653057) and [#2 comment](https://github.com/thelemina418/lem-reader/issues/2#issuecomment-7284655260).

The two orphaned 11-27 verdicts (`15c7c36f…`, `71a5ca47…`) were saved and removed with owner approval before the proof. No orphaned guest, lease or spool entry remained after the acceptance window: at 2026-11-30 23:58 UTC there was no `Runner.Worker` or `qemu-system-x86` process.
<!-- OWNER:lifecycle:end -->

<!-- OWNER:recovery:start -->

`sudo bash ops/lemcentre-runner/verify-recovery.sh` was run after the acceptance window (2026-11-30, against the #110 install). **Exit 0: 37 PASS, 0 FAIL**, plus 1 deliberate note: `lemcentre-awake.service` is installed but not enabled, which is optional.

- The runner service is enabled and active, with Restart=always and RestartSec=10s, running as lemci.
- The factory path unit is enabled and active.
- The factory service is a static oneshot and is not failed.
- The sweep timer is enabled and active, re-arms the factory service, and has OnBootSec ≤ 5 min.
- Pin `75c383eb…` is root-owned 0644. The harness checkout HEAD equals the pin and has no tracked changes.
- The pinned Node is 22.23.4.
- The installed `driver-process` and `factory-validate` match the reviewed source.

A pre-window run (10:08 CST) also passed. The sweep timer was exercised live: the 16:25:29 sweep concluded the cancelled job, as described in the lifecycle section. The reboot drill and unattended-recovery completion are recorded in `docs/verification/2026-11-17-283-unattended-recovery.md` and lemfleet#24. The host has been up since 2026-11-26 10:42 CST, and no reboot happened during the window.
<!-- OWNER:recovery:end -->

<!-- OWNER:enforcement:start -->

Run 2026-11-30T23:58:35Z after the counted window: `node ops/lemcentre-runner/verify-enforcement.mjs --json` exited 0, `passed: true`. Required-check routing did not change during acceptance.

```json
{
  "when": "2026-11-30T23:58:35.679Z",
  "repo": "thelemina418/lem-reader",
  "expectLinux": false,
  "mode": "pre-cutover (Mac produces e2e-reference)",
  "layers": {
    "classic": {
      "contexts": ["checks", "e2e-reference", "factory-validation"],
      "enforceAdmins": false
    },
    "rulesets": [
      {
        "ruleset": "main guardrails",
        "contexts": ["checks", "e2e-reference"],
        "bypassActors": []
      }
    ]
  },
  "mapping": {
    "checks": {
      "producer": {
        "check": "checks",
        "workflow": "ci.yml",
        "job": "checks",
        "runsOn": ["ubuntu-latest"]
      },
      "expectation": {
        "runsOn": ["ubuntu-latest"]
      }
    },
    "e2e-reference": {
      "producer": {
        "check": "e2e-reference",
        "workflow": "ci.yml",
        "job": "e2e-reference",
        "runsOn": ["self-hosted", "macOS", "reference"]
      },
      "expectation": {
        "mac": ["self-hosted", "macOS", "reference"],
        "linuxMustInclude": "lemcentre",
        "linuxMustExclude": "macOS"
      }
    },
    "factory-validation": {
      "producer": {
        "check": "factory-validation",
        "workflow": "factory-validation.yml",
        "job": "factory-validation",
        "runsOn": ["self-hosted", "lemcentre"]
      },
      "expectation": {
        "runsOn": ["self-hosted", "lemcentre"]
      }
    }
  },
  "findings": [],
  "passed": true
}
```

<!-- OWNER:enforcement:end -->

## 6. Acceptance decision (OWNER — intentionally blank)

<!-- OWNER:decision:start -->

**Accepted**, 2026-11-30, by the owner. Candidate `103b99b6b32b7feb1276b7fe34933e8abc8f0b52` (tree `2c5f5a0a`), attempt 7.

This accepts the Lemcentre browser guest as a producer of the PR browser suite (lem-reader #2). It does not change any required check. Moving `e2e-reference` off the Mac is a separate cutover that needs its own explicit owner approval.

Recorded with the decision:

- **Substitute evidence for Mac attempts 1–2, approved by the owner.** Each re-run of run 46462000706 uploaded `playwright-artifacts-reference` under the same name, so only attempt 3's per-engine report survives. The per-attempt job logs (`actions/runs/46462000706/attempts/{1,2,3}/logs`) record:
  - attempt 1: 3669 passed, 1 flaky (`[firefox] inline-footnotes.spec.ts:232`, already known flaky), 17 skipped;
  - attempt 2: 3670 passed, 17 skipped;
  - attempt 3: 3670 passed, 17 skipped;
  - and in every attempt, the 6-test timing pass ended 2 passed and 4 skipped.

  The collector's remaining `pr-suite:e2e-reference:reports` item is answered by these totals. A follow-up names each attempt's artifact separately.

- **Mac nightly.** `evidence.yml` run 46462031554's `exhaustive-reference` failed only on the known #35 row: `chromium/throttled-mobile/essay-long-form/cold`, 927 ms against an 800 ms budget. Its calibration gate passed (`D3-10 gate PASSED`), and its functional results agree with the guest on every engine. #35 stays open; it is not a guest finding.
- **Collector corrections.** Collection ran with the collector fixes that land in this record's PR, all read-only:
  - re-run attempts are read through GitHub's real `attempts/{n}` endpoint;
  - an artifact is credited only to the attempt that uploaded it;
  - the nightly per-engine render no longer crashes on an undefined name.

<!-- OWNER:decision:end -->

## 7. Missing items (tool-computed)

| item                           | who       | why                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pr-suite:e2e-reference:reports | collector | 2 counted run(s) without a reachable per-engine report (artifact playwright-artifacts-reference on run 46462000706 was uploaded by another attempt (2026-11-30T19:38:25Z); this attempt's report was replaced; artifact playwright-artifacts-reference on run 46462000706 was uploaded by another attempt (2026-11-30T19:38:25Z); this attempt's report was replaced) |

## 8. After acceptance: lemfleet re-pin and confirming run (lem-reader #3)

Acceptance attempt 7 ran under lemfleet `75c383e`. The enforced pin has since moved, so this section records the new pin and the run that confirms it. It was written by hand, not by the collector.

**Owner ruling, 2026-12-20:** the re-pin is a transport fix, not a profile change. It needs one confirming `e2e-linux-shadow` run, and acceptance does not restart.

### Why the pin moved

Confirming run [50709977331](https://github.com/thelemina418/lem-reader/actions/runs/50709977331) (2026-12-20) was red for two reasons:

- **Shard 1:** Chromium `block-stepping.spec.ts:219` assumed a paragraph splits across a page turn at the desktop viewport. Fixed by #269.
- **Shard 3:** the suite passed, but retry traces filled the 10 MiB diagnostics cap and the packer dropped `reports/e2e-pr.json`. Fixed by [lemfleet#9](https://github.com/thelemina418/lemfleet/pull/9), which packs the report root first.

### What is installed

| item                       | value                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| enforced lemfleet revision | `af611b8238066f0d9b763d3e28e984d15c83c4d7` (was `75c383e`; #270)                                                        |
| browser guest image        | sha256 `b5d0d8ef24d173b17fba6dbcfa8cc4f32e56f039898607868751b7605d0f0acc` (was `758af7bb…`), built 2026-12-22T17:21:22Z |
| browser payload manifest   | sha256 `8c56a741224cd13c10bd998ab5b2969b49dbc90e1e3b3c6fa15bd79c88523ebc` (unchanged)                                   |
| environment receipt        | matches the environment pin; differs from the previous receipt only in image digest, lemfleet revision and build time   |
| `verify-boundary.sh`       | 0 failing checks, 2026-12-22                                                                                            |
| `boundary-probe`           | success, [run 51123474679](https://github.com/thelemina418/lem-reader/actions/runs/51123474679)                         |
| `browser-guest-smoke`      | success, [run 51123474686](https://github.com/thelemina418/lem-reader/actions/runs/51123474686)                         |

The environment pin (`2ae1044c`), budget (`a7e07356`), calibration (`0e2a5431`) and contention threshold (`15455ace`) are the blobs frozen in §1.

### Confirming run

`e2e-linux-shadow` [run 51123805602](https://github.com/thelemina418/lem-reader/actions/runs/51123805602), attempt 1: **success**. Candidate `316615cc231782c20832daa7bd3a20227e1b6b6a` is an empty commit on `main` `4417a02`, on branch `acceptance/confirm-4417a02`. Every shard exported its report, and the merged `e2e-linux-shadow-report` was produced.

| shard | conclusion | passed | failed | flaky | skipped |
| ----- | ---------- | ------ | ------ | ----- | ------- |
| 1/3   | success    | 1429   | 0      | 0     | 4       |
| 2/3   | success    | 1420   | 0      | 1     | 12      |
| 3/3   | success    | 1394   | 0      | 6     | 33      |

Seven tests failed once and passed on retry. They are undiagnosed:

- Firefox: `review-panel/large-library.spec.ts:183`
- WebKit: `touch-targets.spec.ts:301` (discover), `chrome/theme-appearance.spec.ts:242`, `collections/completion.spec.ts:725`, `pagination/long-work.spec.ts:560`, `review-panel/annotations.spec.ts:418`, `review-panel/large-library.spec.ts:54`

This confirms the transport fix. It does not move any required check; routing `e2e-reference` still needs the owner's explicit go-ahead.

---

Generated by `ops/lemcentre-runner/acceptance-collect.mjs` (read-only).
Contract: `docs/specs/lemcentre-acceptance.md`. Protocol: `ops/lemcentre-runner/acceptance-checklist.md`.
This record is a presentation of evidence, not authority: the Mac stays the
authoritative producer and no required check changes at acceptance time.
