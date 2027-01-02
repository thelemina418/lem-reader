# Release runbook: channels, releases, rollback (issue #47)

Operational runbook for getting Lem Reader in front of readers. The decision
and its trade-offs live in
[ADR 0013](../../docs/adr/0013-release-channels-promote-tested-build.md); the
pipeline itself is [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml)
(workflow **Deploy**), with the release gate in
[`scripts/release-promote.mjs`](../../scripts/release-promote.mjs) and
[`scripts/lib/release-promote.mjs`](../../scripts/lib/release-promote.mjs).
Terms follow [`GLOSSARY.md`](../../GLOSSARY.md) › Channels.

Every step that publishes a Release, promotes or rolls back a deployment,
runs `npm run deploy:vercel`, or changes Vercel domains is done by a person.
Agents may open the version-bump PR and draft the Release notes; see
[AGENTS.md](../../AGENTS.md).

## Channels

| Channel    | Address                                                                | Moves when                                           |
| ---------- | ---------------------------------------------------------------------- | ---------------------------------------------------- |
| Next       | `https://next.reader.thelemina.dev`                                    | Every push to `main` (the `next` job)                |
| Production | `https://reader.thelemina.dev` + Legacy domain `lem-reader.vercel.app` | Only when a Release is published (the `promote` job) |

- **Production moves only on a published release.** Publishing does not
  rebuild: it promotes the exact deployment Next already built from the
  tagged commit, so readers get what was tested on Next.
- Each channel and each domain holds its own local library, settings and
  annotations (per-origin IndexedDB). Moving between them is export and
  import.
- Next sends `X-Robots-Tag: noindex`; the Legacy domain sends
  `Link: <https://reader.thelemina.dev/>; rel="canonical"` and is never
  redirected. Both headers are keyed on the host in
  [`vercel.json`](../../vercel.json).
- Vercel's git integration stays off. Every deploy runs from GitHub Actions
  on a GitHub-hosted runner through `scripts/vercel-cli.mjs`, which raises
  the stack the ~16 MB `/api/ingest` bundle needs.

### What the `next` job does

On every push to `main`, serialized in the `deploy-next` concurrency group
(a running deploy finishes; only the newest waiting push runs after it):

1. `npm ci`, then `vercel pull --environment=production`.
2. `npm run build:api`, then `vercel build --prod` on the runner.
3. Refuses to deploy if the output has no `api/ingest` or `api/report` function
   (`api/report` receives error reports, issue #164).
4. `vercel deploy --prebuilt --prod --skip-domain --meta gitSha=<sha>`: a
   production-target deployment that leaves the Production domains alone and
   records its commit.
5. `vercel alias set <url> next.reader.thelemina.dev`.

A push superseded while still waiting in the queue is never built. Releasing
that exact commit fails (see below); release a later commit instead.

## Cutting a release

1. **Bump.** Open a PR that sets `package.json` `version` to `X.Y.Z`
   (`npm version X.Y.Z --no-git-tag-version` keeps `package-lock.json` in
   step). An agent may open this PR.
2. **Merge** it to `main`.
3. **Wait for Next.** The Deploy workflow's `next` job must finish green for
   the merge commit. On `https://next.reader.thelemina.dev`, Settings shows
   `Next · <version> · <sha>`; confirm the SHA and try the change there.
4. **Publish.** A person creates a GitHub Release with tag `vX.Y.Z` (matching
   `package.json` exactly) on that commit, not marked as a pre-release, and
   publishes it. An agent may prepare it as a **draft** with notes; drafts
   never promote, so publishing it stays a human step.
5. **Watch the `promote` job.** It checks the tag, finds the Next deployment
   for the tagged commit, and runs `vercel promote` on it. Then load
   `https://reader.thelemina.dev` and `https://lem-reader.vercel.app` and
   confirm they serve the new build.

### When the `promote` job fails or skips

The gate fails closed: any of these promote nothing and Production stays
where it was. A draft never triggers the workflow, and a pre-release shows
`promote` as **skipped**; neither is a failure.

| Where it fails / job message                                                             | Meaning                                                                                | Fix                                                                                                       |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Step "Fetch the release tag" (git error)                                                 | The tag couldn't be fetched from `origin`                                              | Check the tag exists on `origin`; re-run the job                                                          |
| `release tag "…" is not a vX.Y.Z tag`                                                    | Tag is malformed (`2.1.0`, `v2.1`, `v2.1.0-rc1`, …)                                    | Delete the Release and its tag; publish again with `vX.Y.Z`                                               |
| `tag vX.Y.Z does not match package.json version "…" at the tagged commit`                | The tagged commit's `package.json` says a different version                            | Delete the Release and tag; tag the commit that carries the bump, or land a bump PR first                 |
| `no ready Next deployment has gitSha …; Next never built this commit, …`                 | Next never built the tagged commit (its run failed, or it was superseded in the queue) | Release a later commit that Next did build: bump again if needed, merge, wait for Next, publish a new tag |
| `N ready Next deployments have gitSha …: <urls>; refusing to guess which one to promote` | The commit was deployed more than once (for example a re-run `next` job)               | In the Vercel dashboard, delete all but one of the listed deployments; re-run `promote`                   |

Re-run a failed `promote` job from its Actions run once the cause is fixed.
Re-running an old `next` run is not a fix: it would re-alias Next to an
older commit and create a duplicate deployment for it.

## Rollback

Use Vercel **Instant Rollback**: in the Vercel dashboard, open the
`lem-reader` project → Deployments and pick the deployment the previous
Release promoted. Every Next build is also a production-target deployment, so
identify it by its `gitSha` meta, which matches the commit of the previous
`vX.Y.Z` tag (`git rev-list -n 1 vX.Y.Z`). Choose **Instant Rollback**. It moves both Production domains back to
that build without rebuilding. There is no custom rollback job.

Production then stays on the rolled-back build until the next published
Release promotes a newer one. Fix forward on `main`, let Next pick it up, and
cut a new release.

## Emergency path: `npm run deploy:vercel`

`npm run deploy:vercel` ([`scripts/deploy-vercel.mjs`](../../scripts/deploy-vercel.mjs))
builds this checkout and deploys it straight to Production, skipping Next.
It is for a person to run by hand, and only when the pipeline itself is
broken **and** Instant Rollback isn't enough (no earlier good build to roll
back to). No agent runs it.

```bash
npm ci
npx vercel login          # first time on this machine
npm run build:api         # api/ingest.js must exist before Vercel detects functions
npm run deploy:vercel     # links .vercel/ on first run
```

Afterwards, Production is serving a build Next never ran. Put the pipeline
back: fix the Deploy workflow, let `next` deploy `main`, then cut a release
so both channels return to promoted builds.

## One-time human setup

Done once per Vercel project; repeat only when recreating it.

1. **Secrets and variables** (repo → Settings → Secrets and variables →
   Actions):
   - `VERCEL_TOKEN` as a secret.
   - `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` as variables or secrets (the
     workflow reads either). The values are in a linked checkout's
     `.vercel/project.json`.
2. **Domains** on the `lem-reader` Vercel project: add
   `reader.thelemina.dev` and `next.reader.thelemina.dev`, and keep
   `lem-reader.vercel.app`. `thelemina.dev` is on Vercel DNS, owned by the
   `thelemina` project.
3. **Git integration** stays disconnected on the Vercel project, so Vercel
   never builds on its own.
4. **Staged-upload Blob store** ([ADR 0026](../../docs/adr/0026-large-uploads-are-staged-in-private-blob-storage.md)):
   create a **private** Blob store and connect it to the `lem-reader` project
   for the Production environment (Next and Production both use it), e.g.
   `vercel blob create-store keepbook-ingest-uploads --access private`, then
   `vercel storage connect keepbook-ingest-uploads`. Confirm
   `BLOB_READ_WRITE_TOKEN` is set on the project (`vercel env ls`): client
   upload tokens are signed with it. Until it is set,
   `GET /api/ingest-upload` answers `{"staging":false}` and PDF/EPUB files
   over ~3MB fail with the generic error, as they did before. Check:
   `curl https://next.reader.thelemina.dev/api/ingest-upload` returns
   `{"staging":true}` after the next deploy, then add a PDF over 4MB on Next.
5. **Live checks** after setup: one push to `main` updates Next and leaves
   Production unchanged; one matching release promotes; one deliberately
   mismatched release fails without promoting.
