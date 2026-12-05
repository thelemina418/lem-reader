# Security policy

## Reporting a vulnerability

Please do not report security vulnerabilities in a public issue.

Use [GitHub's private security advisory form](https://github.com/thelemina418/lem-reader/security/advisories/new) and include the affected surface, reproduction steps or a proof of concept, potential impact, and any suggested mitigation. You should receive an acknowledgement within seven days.

Please allow time for investigation and a coordinated fix before disclosing the issue publicly.

## Supported versions

Keepbook is a hosted web app. Only the current Production deployment at [reader.thelemina.dev](https://reader.thelemina.dev/) is supported, and security fixes ship there through a new release. The Next channel at [next.reader.thelemina.dev](https://next.reader.thelemina.dev/) gets fixes first, on every push to the default branch.

Earlier releases, older commits, self-hosted copies, and forks are not maintained. If you run your own deployment, update it to the latest release to pick up security fixes.

## Security model

The canonical document model is the rendering boundary. Ingestion validates and sanitizes content before it reaches React, and the application does not use `dangerouslySetInnerHTML`. URL ingestion also rejects private and special-use network targets and applies redirect and size limits. The ingestion endpoint refuses cross-site requests, rate-limits each client, and can check for bots ([`docs/ingest-limits.md`](docs/ingest-limits.md)).

These controls reduce risk but do not make arbitrary documents trustworthy. Avoid importing sensitive material into an untrusted deployment, and review a deployment's hosting and retention policies before use.
