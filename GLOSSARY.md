# Keepbook

Language for organizing readings and dividing long works. Existing reader and annotation vocabulary lives in [CONTEXT.md](./CONTEXT.md).

## Language

**List**:
A reader-named, ordered, lightweight grouping of references to whole readings or particular chapters; a reading can belong to several lists. A list does not own its readings or give them separate reading progress. Following a list in order, at the reader's own pace, is simply one way of using it — there is no separate plan, calendar, deadline, or reminder. Lists are reached from the library itself, where choosing one shows its readings in their order; any reading can be added to a list from wherever it appears.
_Avoid_: collection (the former reader-facing name, kept only in stored names), playlist, reading plan, book (when meaning a list)

**List entry**:
One place in a list's order, referring to a whole reading or a particular chapter. Its completion is shared with other entries referring to the same reading or chapter, not a separate attempt.
_Avoid_: copy (membership does not duplicate the reading), reading part (a generated subdivision within a work)

**Chapter**:
A division within a single work, rather than an independent reading grouped into a list.
_Avoid_: list entry (when meaning a division within a work)

**Chapter handoff**:
The reader's ordinary Next/Previous turn at a chapter's true end or start crossing to the neighboring existing chapter in book order — forward lands at the chapter start, backward at its end — while each chapter keeps its own article identity, annotations, and saved position, and the departing chapter's real position flushes before the swap. A layout window boundary is never a handoff; a handoff superseded by a newer reader action lands nowhere.
_Avoid_: chapter concatenation (chapters are never merged), merged article (no replacement article is created)

**Publisher outline evidence**:
The work's own chapter index, captured while the source document is available — same-page nav links whose targets are headings, or a heading-declared Index/Contents card's entries (by title text; hrefs are never fetched, so importing one URL never crawls chapter pages). It guides chapter boundaries only when it reconciles strictly with canonical headings in source order — the publisher's own occurrence ordinals corroborated by the document's occurrence count; otherwise honest heading-derived structure or generated reading parts take over, and captured titles are never rendered as markup.
_Avoid_: site adapter (per-source special cases), scraping (nothing beyond the offered document is fetched)

**Reading part**:
An automatically generated subdivision that makes a long work or chapter manageable to read, without claiming to be an author-written chapter.
_Avoid_: chapter (for a generated subdivision with no authorial basis)

## Channels

**Channel**:
A named, always-on place where readers use Keepbook, each holding its own separate local library, settings, and annotations. Moving between channels never carries a library along, and each channel syncs to its own library; export and import are the only bridge.
_Avoid_: environment (for the reader-facing place), instance, site

**Production**:
The channel readers rely on, showing the most recently published release.
_Avoid_: live, stable, prod site (when meaning a particular address)

**Next**:
The pre-release channel showing the latest merged work before it is released, marked as Next wherever it is shown so its library is never mistaken for the Production one.
_Avoid_: preview (a per-change deploy, which Keepbook does not have), nightly (Next is not scheduled), beta, staging

**Legacy domain**:
The original Production address, kept serving Production so existing readers' libraries stay reachable, and nudging them once to carry their library to the primary address by export and import.
_Avoid_: old site, mirror (it is the same Production, not a copy)

**Release**:
A published, versioned decision that a specific build already proven on Next becomes Production.
_Avoid_: deploy (for the act of going live), tag (for the decision itself)

## Accounts and sync

**Library**:
Everything a reader has kept in Keepbook: their readings as saved (with corrections), images, annotations, reading positions, lists, highlight slots, and the library name. What sync, export, and import carry.
_Avoid_: readings (for the whole library), account data, vault

**Local-only**:
Using Keepbook with no account: the library lives on one device and moves only by export and import. Complete, free, and permanent — never a trial or a lesser mode.
_Avoid_: free tier, offline mode, guest

**Thelemina account**:
A reader's one sign-in across Thelemina products. It identifies the reader; it holds no product's library, and having one never changes what Keepbook does on the device.
_Avoid_: Keepbook account, profile, user (for the reader-facing identity)

**Sync**:
Keeping a reader's library the same on every device they sign in on, through the hosted service, while each device keeps a full working copy that reads and saves offline. Device settings stay behind.
_Avoid_: backup, cloud save, upload, reprocessing (re-running ingest is a different act)

**Device setting**:
A preference that belongs to the device rather than the library — how text looks and sounds here — and stays put when the library syncs.
_Avoid_: local setting, display preference (when meaning the synced kind)

**Sync plan**:
The paid Keepbook plan that turns on sync for a Thelemina account, starting with a trial. Other Thelemina products have their own plans. When it ends, the library stays on every device as local-only.
_Avoid_: subscription (that is following a feed), premium, pro

**Parallel edit**:
The same note changed on two devices before they synced. Both versions are kept and shown until the reader chooses one; neither is silently discarded.
_Avoid_: conflict, merge conflict, overwrite

**Theme**:
A named visual family — its palette, materials, and identity — that always comes in both a Light and a Dark version. Choosing a theme never chooses an appearance.
_Avoid_: theme (when meaning one palette such as "Night"), skin, mode

**Appearance**:
Whether the chosen theme shows its Light or its Dark version, or follows the device's system setting. Flipping it keeps the theme.
_Avoid_: theme (when meaning light/dark), dark theme, color scheme

**Progress ribbon**:
The band along the top edge (under the reader bar) or the bottom edge of the reading view showing how far through the current reading the reader is. It is decorative; screen readers hear progress another way. Its placement and look are device settings, kept across theme and appearance changes. At the bottom it sits on the very edge, below the transport bar, so it never moves when read-aloud starts or stops. It stays in full-page reading — it is the orientation cue that remains.
_Avoid_: hairline, progress bar (when meaning the reader's ribbon)

**Custom theme**:
A theme the reader makes by duplicating another theme and editing its Light and Dark versions side by side. It is named, renamable, and deletable, and travels with the library like highlight slots do; which theme a device shows stays a device setting.
_Avoid_: custom slot, custom light / custom dark (as separate themes)

**Theme set**:
A group of themes released together around one idea, such as a future Pride set.
_Avoid_: list (that groups readings), theme pack
