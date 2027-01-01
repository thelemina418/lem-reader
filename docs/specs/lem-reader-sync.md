# Keepbook Sync

Status: product design confirmed through a design interview (2026-12-04); not started. Stage 1 is tracked in #145. The sync-engine choice waits on the spike in #146.

Language: [GLOSSARY.md](../../GLOSSARY.md) (Accounts and sync). Decisions: [ADR 0017](../adr/0017-local-only-free-forever-hosted-sync-paid.md) (what is free and what is paid), [ADR 0018](../adr/0018-sync-carries-the-whole-library.md) (what sync carries and how it merges), [ADR 0019](../adr/0019-no-end-to-end-encryption-at-launch.md) (no end-to-end encryption at launch).

## Goal

Let readers carry their **library** to every device they use, through an optional **Thelemina account** and a paid **sync plan**. Local-only Keepbook stays free, complete, and account-free. Sync must pay for its own hosting with a small margin; it is not a growth business.

**Positioning:** the calm, accessible reader that carries your library. It is not "a lighter Readwise". Features that don't serve calm reading, orientation, and accessibility stay out: AI summaries, social features, feed-triage workflows.

## 1. Delivery order

1. **Professional free launch (#145).** Local-only, no backend:
   - rename to **Keepbook** in everything readers see ([ADR 0020](../adr/0020-product-name-keepbook-internal-names-unchanged.md))
   - ingest abuse protection
   - legal and support pages, accessibility statement
   - installable web app with a share target
   - data safety
   - #143 and #144
   - content-free error monitoring
   - wording cleanup
   - landing page
   - mobile quality (#35)
2. **Sync beta.** The owner plus invited readers, no billing. Proves merging and parallel edits on real libraries.
3. **Paid Sync.** Billing and trials. Waits on a legal entity and the published shutdown promise.

## 2. Business

- **Price:** $3/month or $24/year, with the yearly option shown first. Sold through a merchant of record that handles international sales tax. No one-time purchase, and no ads, ever.
- **Trial:** the sync plan starts with a 30-day trial and no card. A free account doesn't include sync.
- **Lapse:** when the plan ends, the library stays on every device as local-only. The server copy is kept for 90 days and then deleted, with a warning first.
- **Included:**
  - sync across devices
  - saving into the library from anywhere, done by the server (iOS Shortcut, share links)
  - uploads beyond the current 4.5 MB request limit
  - later, the Obsidian plugin
- **Shutdown promise:** at least 90 days' notice, the library is already on the reader's devices, and export always works.
- **Cost shape:** per-reader storage costs pennies. Fixed costs (database, auth) dominate, so roughly 15–20 paying readers break even.

## 3. Accounts

- **One Thelemina account across Thelemina products.** Identity and billing customer are shared; each product has its own plan. Each product runs its own sync service and data store. Shared sync code is pulled out only when a second product actually needs it.
- **Sign-in:** a one-time email code plus passkeys. No passwords, and no magic links: on iOS a link opens Safari, not the installed app, and the two have separate storage.
- **Screens:** Keepbook builds its own sign-in screens to its own accessibility standard, with no embedded provider widget. Hosted checkout is acceptable, but check its accessibility before choosing a payment provider.
- **Lifecycle:**
  - The first sign-in on a device that already has a library merges, with a preview, reusing import's conflict machinery.
  - Signing out leaves the library on the device, unless the reader chooses "sign out and remove from this device".
  - Account deletion deletes server data, and export is always available.

## 4. Sync behaviour

[ADR 0018](../adr/0018-sync-carries-the-whole-library.md) has the full rules. In short:

- **What's carried:** the whole library, including article content, corrections and images. **Device settings** stay on each device.
- **Merging:**
  - Additions from every device are combined.
  - A **parallel edit** keeps both versions, visibly, until the reader picks one.
  - An edit beats a delete.
  - For a reading position, the newest wins.
  - For ordered sets (highlight slots, a collection's order, corrections), the newest whole set wins.
- **Same reading:** the same address saved on two devices is one reading. Highlights that don't match re-match by quote, and any still unmatched are shown as orphans, never moved silently.
- **Channels:** each channel syncs to its own library under the account. A device on an older version pauses sync until it is refreshed.
- **Encryption:** none end-to-end at launch. The service can read libraries; they are encrypted at rest.

### Device settings vs library

| Device setting (stays put)             | Library (syncs)                      |
| -------------------------------------- | ------------------------------------ |
| Text size, font, line spacing, margins | Highlight slots and the default slot |
| Theme                                  | Starter-article removal              |
| Reading mode                           | Library name                         |
| Margin notes on/off                    |                                      |
| Read-aloud voice and rate              |                                      |
| Progress ribbon look and visibility    |                                      |

### Data-model prerequisites (from the code as of v2.2.0)

- ~~Article content needs a text identity that holds across devices (#144).~~ Done: the text stamp carries a `textId`, a fingerprint of the original's normalized text, alongside the per-device revision. Records saved before it are trusted on revision alone on their own device. Import stamps them with the article they travelled with (`src/content/sameText.ts`).
- Article IDs for addresses that differ only in their query string collide (#143).
- Deletes are hard deletes, so tombstones are needed.
- Highlights have only `createdAt`, so they need a modification time.
- Preferences are one `reader-prefs` record and need splitting into device settings and library preferences.
- Original PDF and EPUB bytes aren't kept, except a PDF read in printed pages ([ADR 0027](../adr/0027-printed-pages-keep-the-pdf-beside-its-text.md)). Sync carries the stored article, not the source. A kept PDF is part of its article (or PDF book), so it must travel too. Export/import already carries it (bundle v18, the `keptFiles` table), and sign-in merging should reuse that path. A choice to turn printed pages on is gained in a merge, never lost. A device that receives the article without its file says so and asks for the file.

## 5. Platforms and integrations

- **Mobile:** an installable web app, not React Native. Sync also protects against Safari evicting stored data. Saving:
  - Android and desktop: Web Share Target, free, at stage 1.
  - iPhone: an iOS Shortcut through the sync API.
  - A native iOS share extension only if demand justifies it.
- **Obsidian:** free Markdown export of highlights and notes in the open app, following common Obsidian conventions. The paid Obsidian plugin comes after launch and pulls one way, from Keepbook into Obsidian.
- **Code:** the client stays MIT in this repository, sync client included. The sync server and billing go in a private repository. The client and server talk through a small, versioned sync API documented here. Self-hosting stays possible but isn't promised.

## 6. Measurement and privacy

- Cookie-free page analytics on the landing page only.
- In the app: error reports that never contain article URLs, titles, text, or annotations. No usage tracking.
- The privacy policy states: no analytics on content, no selling data, and deleting the account deletes its data.

## 7. Web addresses

- The app stays at `reader.thelemina.dev` permanently. Libraries are tied to their web address, so moving the app would strand local-only libraries again.
- The landing page lives at `thelemina.dev/keepbook`, with `thelemina.dev/reader` redirecting there, and never replaces the app's root page.

## Open

- **Sync engine:** Dexie Cloud or a custom protocol (#146). The hosting provider follows from that choice.
- **Legal entity** before paid Sync, then a US trademark application for Keepbook (Classes 9 and 42).
