# Lemcentre outage runbook

Status: written for the state after the #3 cutover; **not yet rehearsed**.
The first live use should follow it step by step and record what differed.

Lemcentre produces two of the three required checks: `e2e-reference` and
`factory-validation`. While it is down they stay queued and merges are
blocked. That is the intended behavior
([ADR 0029](../adr/0029-linux-is-the-only-reference-platform.md)). There is
no standby machine and no automatic fallback, and the Mac is not an option:
it has left CI.

There are two answers, in this order:

1. **Repair Lemcentre** (phase A). This is the normal one.
2. **Switch `e2e-reference` to hosted macOS** (phase B), only when the owner
   decides that repair will take too long. Record who decided, when and why
   in the incident issue.

Never remove or rename a required check to get a merge through.

## A. Repair

On Lemcentre, both checks are read-only:

```bash
sudo bash ops/lemcentre-runner/verify-recovery.sh    # services, timers, lease
sudo bash ops/lemcentre-runner/verify-boundary.sh    # accounts, launchers, pin
gh api repos/thelemina418/lem-reader/actions/runners \
  --jq '.runners[] | {name, status, busy}'
```

Reinstalling and provisioning are covered by
[ops/lemcentre-runner/README.md](../../ops/lemcentre-runner/README.md).
Queued jobs start by themselves once the runner reconnects.

## B. Switch `e2e-reference` to hosted macOS

Open a PR that changes only the routing:

1. In `.github/workflows/ci.yml`, replace the `e2e-reference-shard` and
   `e2e-reference` jobs with a call to the hosted workflow and an aggregator
   that keeps the required name:

   ```yaml
   e2e-reference-macos:
     uses: ./.github/workflows/e2e-hosted-macos.yml

   e2e-reference:
     needs: e2e-reference-macos
     # Without always(), a red run would SKIP this job, and GitHub counts a
     # skipped required check as passing.
     if: always()
     runs-on: ubuntu-latest
     steps:
       - env:
           RESULT: ${{ needs.e2e-reference-macos.result }}
         run: |
           echo "hosted macOS: $RESULT"
           test "$RESULT" = "success"
   ```

2. `tests/unit/ops/e2e-reference-lane.test.ts` asserts the Linux routing, and
   it runs in the required `checks` job. Skip it in the same PR, with a
   comment that names the incident issue.

What to expect while the switch is in place:

- The PR tests its own routing: its `e2e-reference` comes from hosted macOS.
- The hosted job skips itself on `main` (#226), so `e2e-reference` is red on
  `main` after each merge. PRs are what it gates.
- `factory-validation` still needs Lemcentre and stays queued. Only classic
  protection requires it, so the owner's admin bypass can merge without it;
  the ruleset still enforces `checks` and `e2e-reference`. Each such merge is
  the owner's own decision. Run `npm run test:unit -- --run` on the merge
  candidate first.
- `verify-enforcement.mjs` fails on the producer of `e2e-reference`. That is
  deliberate: this is not the canonical state.

## C. Enforcement layers: repair to the canonical sets

Neither an outage nor phase B needs an enforcement change: the required
checks stay `checks`, `e2e-reference` and `factory-validation` (classic), and
`checks` and `e2e-reference` (ruleset "main guardrails"). Use this phase only
if something changed them. Repair both layers together, because a change to
one silently redefines the gate.

Read the current state (read-only):

```bash
node ops/lemcentre-runner/verify-enforcement.mjs
gh api repos/thelemina418/lem-reader/branches/main/protection
gh api repos/thelemina418/lem-reader/rulesets
gh api repos/thelemina418/lem-reader/rulesets/27907308
```

Repair the classic layer (PUT replaces the whole protection object — send
the complete desired state, not a delta):

```bash
gh api -X PUT repos/thelemina418/lem-reader/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": {
    "strict": false,
    "contexts": ["checks", "e2e-reference", "factory-validation"]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": false,
    "require_code_owner_reviews": false,
    "require_last_push_approval": false,
    "required_approving_review_count": 0
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
```

Repair the ruleset layer (PATCH `rules` replaces the rules array — send
every rule the ruleset must keep):

```bash
gh api -X PATCH repos/thelemina418/lem-reader/rulesets/27907308 --input - <<'JSON'
{
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "checks", "integration_id": 15368 },
          { "context": "e2e-reference", "integration_id": 15368 }
        ]
      }
    }
  ]
}
JSON
```

Recorded deliberate state (verify-enforcement asserts both):

- classic `enforce_admins: false` → **admin bypass ON** (the owner merges
  own PRs through it — lemfleet ADR-0012). `true` is a surprise, not a
  hardening.
- classic layer requires a pull request with 0 approvals (direct pushes to
  `main` go through a PR; the admin bypass still applies).
- ruleset "main guardrails" (id 27907308 since the move to `thelemina418`;
  the pre-move id was 24549266) targets `refs/heads/main`, has **no bypass
  actors**, blocks deletion and force pushes, and pins both checks to the
  GitHub Actions app (`integration_id` 15368).
- `factory-validation` lives in the classic layer only — do NOT add it to
  the ruleset.

## D. Return to Lemcentre

1. Finish phase A until both verifiers pass.
2. Revert the phase B PR. The revert's own `e2e-reference` runs on Lemcentre
   and proves the route.
3. `node ops/lemcentre-runner/verify-enforcement.mjs` exits 0 from `main`.
4. Re-run `factory-validation` on open PRs that queued during the outage.
5. Record the incident: dates, reason, runs, merges made without
   `factory-validation`, and anything this runbook got wrong.

## History

Until the cutover this runbook covered returning to the Mac, and to the
desktop-user runner that preceded #277. Both are gone as targets: the Mac has
left CI, and the desktop-user runner exposed the desktop account to PR code
and cannot run the browser guest. The old procedure is in this file's git
history.
