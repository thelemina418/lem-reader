# Sync carries the whole library; each device keeps a full, primary working copy

Sync could have carried only annotations and positions and re-fetched each article's content on every device. We decided sync carries the whole **library**: articles as saved (with their corrections), images, highlights, notes, tags, collections, reading positions, completions, and highlight slots. Each device keeps a full working copy that reads and saves offline and stays primary. The service copies changes between devices; Lem Reader never becomes an online app with an offline cache. **Device settings** (text size, font, spacing, margins, theme, reading mode, margin notes, read-aloud voice and rate) stay on each device.

## Considered options

- **Sync annotations and positions only; re-ingest content per device** (rejected):
  - Uploaded PDFs and EPUBs keep no original bytes, so there is nothing to re-ingest from.
  - Dead or changed links would leave highlights stranded.
  - Two independent ingests can differ while carrying the same per-device revision number, so stored coordinates would be trusted against the wrong text. This contradicts [ADR 0001](0001-single-canonical-reading-location.md)'s single canonical location and the rule that annotations never silently re-attach.
- **Cloud-primary with a local cache** (rejected): it would contradict local-first and [ADR 0017](0017-local-only-free-forever-hosted-sync-paid.md), where a lapsed plan leaves a working local library.

## Consequences

- **Merge rules:**

  | Case                                                              | Rule                                                                                                       |
  | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
  | Highlights and article notes                                      | Additions from every device are combined.                                                                  |
  | Same note edited on two devices (a **parallel edit**)             | Both versions are kept and shown until the reader picks one.                                               |
  | Edited on one device, deleted on another                          | The edit wins.                                                                                             |
  | Reading position                                                  | The newest wins.                                                                                           |
  | Ordered sets (highlight slots, a collection's order, corrections) | The newest whole set wins, as [ADR 0012](0012-ordered-slots-with-stable-identity.md) already treats slots. |

- **Same reading:** the same address saved on two devices is one reading. The first copy to reach the service is kept. The other device's highlights re-match by quote, and any that don't match are shown as orphans.
- **Sign-in and sign-out:** a device that already holds a library merges it into the account with a preview, reusing import's conflict machinery. Signing out leaves the library on the device as local-only, unless the reader explicitly removes it.
- **Channels:** each channel syncs to its own library under the account ([ADR 0013](0013-release-channels-promote-tested-build.md)). A device on an older schema pauses sync until it is refreshed, rather than overwriting fields it does not understand.
- **Prerequisites in the data model:**
  - Article content needs a text identity that holds across devices, not a per-device revision counter.
  - Deletions need tombstones.
  - Highlights need a modification time.
  - The single preferences record must split into device settings and library preferences.
  - Article IDs for addresses that differ only in their query string must stop colliding.

**Amendment (ADR 0022):** reader-made custom themes are library content and sync like highlight slots; which theme and appearance a device shows stays a device setting.

**Amendment (issue #168):** the progress ribbon's thickness, color, and visibility are device settings too.

**Amendment (issue #243):** the **Library name** is library content and syncs. It is one value, so the newest name wins, as a reading position does. It is stored as its own `library-name` row outside the preferences record, so it needs no part of the preferences split. Until sync exists it travels by export and import: an import gives the name to a library that has none and never replaces a name the reader already chose (the starter-choice rule in [ADR 0004](0004-starter-article-removal.md)).
