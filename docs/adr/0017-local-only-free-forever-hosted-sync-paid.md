# Local-only stays free and complete; only the hosted sync service is paid, and only its server is private

Lem Reader is adding accounts and sync, and the hosted service has to at least cover its own running costs. We decided that **local-only** use stays free, complete, and account-free permanently. No reading, annotation, ingestion, or export feature ever moves behind an account or the **sync plan**. What people pay for is the hosted service and what depends on it: sync, saving from anywhere through the server, larger uploads, and the Obsidian plugin. The client stays MIT-licensed in the public repository, sync client included. The sync server and billing live in a separate private repository. The client talks to the server only through a small, versioned sync API that is documented in the public repository.

## Considered options

- **Ads** (rejected permanently): they contradict the product's anti-references (attention-seeking chrome), they need tracking, and at this scale they would earn almost nothing.
- **Gating reading features (a "Pro" tier)** (rejected): it would turn local-only into a trial and break the trust story that makes a one-person paid service credible.
- **One-time purchase** (rejected): sync has recurring costs, and a one-off payment can't cover them.
- **Private sync client / monorepo split of the public base** (rejected): the sync client ships to every browser as readable JavaScript, so keeping it private hides nothing. Splitting the repository would multiply an already heavy CI pipeline for no gain.

## Consequences

- Accounts are a **Thelemina account** shared across Thelemina products. Identity and billing are shared; each product has its own plan and runs its own sync service. Shared sync code is pulled out only when a second product actually needs it.
- When a sync plan lapses, the library stays on every device as local-only. The server copy is deleted after a grace period, with warning. Paid Sync launches with a public shutdown promise: at least 90 days' notice, and export always works.
- Free counterparts of paid conveniences stay in the open client: for example, Markdown export of highlights and notes alongside the paid Obsidian plugin.

Confirmed through the [Lem Reader Sync design interview](../specs/lem-reader-sync.md).
