# Keepbook

A calm, booklike reader for web articles and documents: long-form content is normalized once at ingest, then presented as responsive pages or a clean scrolling view — local-first, with an optional account that syncs the library across devices.

## Language

**About page**:
A static page about Keepbook itself rather than the reader's library: the privacy policy (#/privacy), the terms of use (#/terms) and support (#/support), with the accessibility statement to join them. Reached from the About list at the foot of Reading settings, which every destination can open; it has no shell-nav link.
_Avoid_: legal page (support and the accessibility statement are not legal text), info page

**Article address**:
The cleaned form of the URL a URL article was saved from: lowercase host, no default port, fragment or tracking parameters, and the remaining query parameters sorted. Two saves with the same article address are the same article; distinct article addresses never share an id (ADR 0021).
_Avoid_: canonical URL (the page's own declared link), source URL

**Annotation panel**:
The controls for one highlight and its optional note and highlight tags, treated as one editing session. Closing saves the note and returns the reader to where they opened it — until the reader turns the page: a page turn never opens a panel, and the reader's place follows the new page rather than staying on a highlight left behind. Deleting a highlight that carries a note is confirmed in place within the panel, with the note still in view; a highlight without a note deletes at once. While Highlights and notes sits in the margin, the panel opens beside the passage and never over the list. Each of the panel's actions has a plain key — a slot's digit (a slot tap), A to adjust, C to copy (Shift+C as a Markdown quotation with its source and note), D or Delete to delete, N for the note — that does exactly what its button does, and only while that button is offered: never while typing in a field, and never during a delete confirmation, which only an explicit choice of Delete answers.
_Avoid_: separate highlighter and note windows, annotation editor

**Highlight adjusting**:
Changing where an existing highlight starts and ends, begun deliberately with Adjust in the annotation panel. While adjusting, each end of the highlight has a handle that can be dragged or moved from the keyboard, and in pages the page can turn so an end crosses onto the next page. Handles snap to words (a single character with a modifier), stop at a neighboring highlight's edge — highlights touch but never overlap — and never bring the two ends closer than one word; an adjusted extent obeys the same rules as a new highlight. Done saves the new extent and Escape cancels. The highlight stays the same highlight — its note, highlight tags, color and creation time are kept; only its passage changes. X leaves words out of its middle as a skipped section.
_Avoid_: resize, re-highlight, editing a highlight (that is the annotation panel's whole session)

**Skipped section**:
A stretch in the middle of a highlight that isn't part of it, made while adjusting the highlight. It has two handles of its own, and a highlight can have several. The highlight is still one highlight with one note and one place in every list. The skipped words stay readable, with no fill and a thin dotted line under them, and wherever the passage is written out (a list, a copy, an export) "…" stands for them. A highlight with skipped sections is shown only where its exact words are found.
_Avoid_: ellipsis (that is only the mark), gap, split highlight, multi-part highlight

**Bookmark**:
A place in a reading the reader marked to come back to, with an optional note. It marks a block, by the words that open it. S marks the current block (in block stepping) or the first block in view, and on a marked block opens its bookmark. A small mark shows beside the block, filled when it has a note, and Highlights and notes lists it in reading order. A reading can have several. It is not the reading position, which Keepbook keeps by itself.
_Avoid_: saved place, pin, favorite, reading position

**Reading mode switch**:
Moving between pages and scrolling. The line the reader is reading stays at the same height on the screen, moving only as far as the other layout forces, and a selection in progress carries across with the selection toolbar back on it — arriving in pages, on the page holding the end the reader was last extending.
_Avoid_: view toggle, layout switch

**Margin note**:
A highlight's note shown read-only in the margin beside its passage, tied visibly to its highlight, without the reader opening anything; opening it opens the annotation panel. On unless the reader turns it off, in both reading modes, and simply absent when the margin is too narrow — never moved above, below, or into a sheet. While Highlights and notes sits in the margin it stands in for them. Article notes are never margin notes: they have no passage.
_Avoid_: sticky note, comment, popover, gutter note

**Highlights and notes**:
One reading's annotations, read alongside the reading: every highlight in reading order, in full and as plain text, with a small marker in its color (numbered when it matches a highlight slot), its note and its tags; article notes ahead of them, and the reading's bookmarks among them. It sits open beside the text without dimming it. Where the margin is too narrow the text column slides over to make room, never narrowing, so no line or page changes; only where even that is not enough does it open over the reading, when asked. In a book it opens on the chapter being read, and can show another chapter or the whole book: that is browsing, and never moves the reading. Choosing an entry goes to its passage. The list narrows by type (highlights, highlights with notes, article notes, bookmarks), by highlight slot (a slot stands for every highlight carrying all its tags, or its color when it has none), by annotation tag, and by search over quotes, notes and tags. A tick for each listed highlight runs down its edge in the highlight's color, longer when it has a note and outlined while on the page. Whether it sits open, and whether its entries are shortened, are device settings. While the reader's focus is in it, it answers its own keys and the page's shortcuts stand down: the arrows move between entries, C copies the passage, Shift+C copies it as a Markdown quotation with its source and note, D or Delete deletes, S bookmarks the reader's place, A or Escape closes, and F6 returns to the page. A opens it from the reading and closes it from there too, and so does a click on the empty page beside the text; a click in the text leaves it open, since it is there to be read beside. Another chapter's highlight or bookmark can be read, copied and gone to, and is edited or deleted in its own chapter.
_Avoid_: drawer, popover, sidebar, Notebook (that is the cross-library destination), annotations list

**Highlight stepping**:
Moving to the next or previous highlight in reading order from the keyboard, turning the page when needed and landing on the highlight. It always means the next highlight in the reading — what Highlights and notes is currently searching or filtering never narrows it.
_Avoid_: highlight navigation (too broad), jump (that is activating an entry)

**Notebook**:
The cross-library destination listing highlights and article notes together, with All, Highlights, and Article notes type filters, search over quotes, notes, and annotation tags, combined counts labeled annotations, and per-row navigation — highlight rows jump to their passage; article-note rows carry an explicit Open article action at the saved reading position. Canonical route #/notebook; #/annotations, #/highlights and #/review remain legacy aliases.
_Avoid_: Annotations review, Highlights review (for the combined surface), My Keeps (the library is everything kept), My Saves (saving is how highlights and articles are made)

**Feed**:
The destination showing recent items from the feeds the reader follows, where new feeds are followed. A feed is one site's source of items; the Feed is the one stream they make together. Canonical route #/feed; #/discover remains a legacy alias.
_Avoid_: Discover, Feeds (for the destination)

**Unfinished**:
The library view a reader lands on: every reading not yet finished — unread and in progress together, books included. The whole library is the All view, one choice away.
_Avoid_: To read, Queue, Inbox, Active

**In progress**:
A reading the reader has actually begun reading — moved past its opening or spent some time reading it — and not finished. Opening a reading, including the open that follows adding it, does not make it in progress; until real reading happens it is unread. In-progress readings are what Continue reading shows; the library's views are Unfinished, Finished, and All.
_Avoid_: opened, started (when meaning merely opened), active

**Mark unread**:
Returning a begun reading to unread on purpose: its place goes back to the opening and the time already spent no longer counts toward its being in progress, though reading stats keep that time. For a book, every chapter goes back to its opening. Annotations are never touched. Offered from the ⋯ menu of an in-progress or finished reading; it gives up the reader's place, so it is confirmed in place. Distinct from Mark unfinished, which undoes finished and keeps the place.
_Avoid_: not started, reset, remove from Continue reading (nothing is hidden; the reading is unread)

**Continue reading**:
The library section holding every in-progress reading, most recently read first, each as a card with enough to recognize it at a glance: its full title, author, where it came from (or which chapter, for a book), how much is read, and when it was last read. It runs sideways on wide screens and stacks downward on narrow ones. Each card has a ⋯ menu with Mark finished and Mark unread.
_Avoid_: rail, recent, In progress view (there is no such view)

**Library section**:
One of the headed parts of the library page — Continue reading, Books, and Articles — each of which the reader can collapse and expand. Which sections are collapsed is a device setting.
_Avoid_: tab, panel, view (the views are Unfinished, Finished, and All)

**Lists strip**:
The slim row of chips under the library's masthead: All readings, one chip per list (its name and how many readings it holds), and New list. Choosing a list shows that list's readings in order in place of the library sections, on the same page; All readings brings the sections back. The strip is not drawn while the reader has no list (spare-chrome silence) — the first list is made from a reading's Add to list.
_Avoid_: collections page, tabs, playlist bar

**Source**:
Where an article came from: the site it was saved from (named by its address, without "www."), or, for an article added from a file, the kind of file. The reader can override it in Reading details. Articles can be ordered and grouped by source: sites first, then files by kind (PDF, EPUB, Markdown, HTML), then pasted articles, then the bundled samples.
_Avoid_: origin, publisher (the site is not always the publisher), domain

**Library name**:
The name the reader gives their library, shown as the library's masthead and in the browser tab; "My library" until they choose one. It belongs to the library, so it travels with sync, export, and import.
_Avoid_: title, Saved articles (the former heading), workspace name

**Reading details**:
The one editor for what the reader says about a reading rather than what it contains. For an article: its article tags and its display title, author, published date, and source link. For a book: its tags and its display title, author, and published date, which name the book everywhere it appears. A chapter's own Reading details changes only its tags; its title, author and date belong to the book. The reader's version sits on top of what was added, never replacing it, and each field can be reset. Opened from the reader and from the library row alike, and for a book from its book page.
_Avoid_: tag menu, edit metadata, article info

**Article note**:
An independent reflection attached to an article rather than a highlighted passage. An article can have multiple article notes, each editable and deletable.
_Avoid_: highlight note (when no passage is attached), article tag

**Annotation tag**:
A label attached to an individual highlight or article note, independent of the article's tags.
_Avoid_: article tag (when the label belongs to an annotation)

**Offline launch**:
The installed app opening with no network: the library and saved articles are already on the device, and the service worker supplies the app itself and its fonts. Adding an article still needs the network and says so. A new version takes over at the next launch, never during an open session (ADR 0032).
_Avoid_: offline mode (there is no mode to switch), sync

**Starter article**:
Getting Started with Keepbook, the optional introductory article supplied with a new library.
_Avoid_: permanent fixture, mandatory tutorial

**Read-aloud**:
The reader feature that speaks an article's text while showing where speech is.
_Avoid_: TTS mode, text-to-speech, narrator

**Spoken word**:
The single moving indicator marking the word being spoken right now; it is position, not an annotation. Only shown when the voice reports words — it never covers more than one word, not even for an instant at a sentence's start. It always keeps an underline, so it is never told apart from a highlight by color alone. Its look is a device setting.
_Avoid_: TTS highlight, speech mark, cursor

**Spoken sentence**:
The quieter indicator marking the whole sentence being spoken, drawn beneath the spoken word; position, not an annotation. Off unless the reader turns it on — except that when the voice reports only sentences, it is the one indicator shown. Its look is a device setting.
_Avoid_: active sentence, sentence highlight, current line

**Follow level**:
How closely the reader can follow speech with a given voice — word, sentence, passage, or progress-only. Determined by the voice's timing capability, discovered per session; never promised by the platform.
_Avoid_: degradation ladder, fallback mode, capability tier

**Full-page reading**:
A temporary way of reading with the app's header and the reader bar gone and the page filling the screen (true fullscreen where the device allows it). Only the progress ribbon and, while read-aloud is active, the transport bar stay. The reader bar, the way out, and the page-turn controls (the chevrons and the page indicator) appear together on reveal — pointer movement, a tap, or keyboard focus on one of them — floating over the page, and fade again after a moment idle; keyboard and swipe page turns work while they are hidden, and Escape always leaves. Entering and leaving keep the reader's place. Not remembered between sessions, and not a reading mode — both reading modes work inside it.
_Avoid_: focus mode (focus means keyboard focus here), zen mode, immersive mode, distraction-free mode

**Transport bar**:
The fixed reader control bar for read-aloud: play/pause, stop, skips, follow level, and rate.
_Avoid_: player, mini-player, audio controls

**No-content state**:
The surface's honest answer to "there is nothing here yet" — a title and one sentence, inviting the first action. Distinct from a filtered miss and from spare-chrome silence.
_Avoid_: blank state, placeholder

**Filtered miss**:
The surface's answer to "your filters matched nothing" — states the miss and offers the way back. A dead end with an escape hatch, never worded as if the library were empty.
_Avoid_: no results (when filters are the cause), empty state

**Spare-chrome silence**:
The deliberate choice to render nothing at zero for incidental chrome (rail, stats line, tag filter, lists strip, nav destinations). Silence is the empty state; no backfill copy.
_Avoid_: hidden state, missing empty state

**Share landing**:
Opening Keepbook from another app's share sheet (the Web Share Target, a GET to the app root carrying `share-title`, `share-text` and `share-url`). A share carrying an http(s) link opens Add to Library with that link filled in and focus on Add; the reader confirms, so a share is never added unasked, and the add then follows the same ingest guards and refusals as a pasted link. A share with no usable link lands on the library with a calm notice, never an error.
_Avoid_: share route, share handler

**Refusal**:
Ingest declining content it was offered — only when there is nothing reliable to show (no extractable text), the content cannot be reached, or safety forbids it — with a calm reason and the reader's input preserved. A no, not a failure. Readable text with rough edges is never refused; it is admitted flagged.
_Avoid_: error (for ingest declines), rejection

**Flagged**:
The third ingest outcome, between refusal and confident admission: an article whose text was read enters the library carrying a reader-visible limit — content that could not be processed, unreliable highlights — disclosed in place, never silently. "The article was admitted flagged."
_Avoid_: partial success, best-effort, degraded (as reader-facing words), warning-only admission

**Error**:
An operation that failed — loading, saving, importing. Named honestly as a failure of the reader, with a next step, never blamed on the content or the reader.
_Avoid_: refusal (for operation failures)

**Error report**:
The record of a failure sent for the maintainers to see: an uncaught error in the app, or an ingest request that ended in a server error. Built only from an allowlist of fields — build version, where the failure came from, the kind of error and positions in the app's own code — so it never holds an article's URL, title, text, highlights or notes (docs/error-reports.md). A refusal is never an error report.
_Avoid_: crash log, telemetry, analytics (error reports are none of these)

**Status region**:
The one polite, atomic live-region card that carries loading, error, and announcement copy on a surface. One per surface seam; it pre-exists so announcements are heard.
_Avoid_: toast, notification, alert (for non-urgent states)

**Loading card**:
The quiet visual a surface shows while it opens — a small book leafing over above one line naming what is opening. It appears only when opening takes long enough to notice, and once shown it never flickers away. It is decorative: the surface's status region carries the words assistive tech hears, once.
_Avoid_: spinner, skeleton, loader (for this visual)

**Article tag**:
A label attached to an article, used to organize the library and filter highlights by their article.
_Avoid_: highlight tag (when the label belongs to the article)

**Highlight tag**:
A label attached to an individual highlight; a kind of annotation tag, independent of the article's tags.
_Avoid_: article tag (when the label belongs to the highlight)

**Estimated reading time**:
A whole-article estimate of how long the text takes to read at a fixed typical pace, shown on library rows; a book row shows one total across its chapters. It counts the article's main text (code included, images not); the notes at the end are reference material and are left out, and so are hidden blocks. It describes the article, never the reader — it does not change as you read and is never learned from your sessions.
_Avoid_: time read, time left, reading speed (the accrued "read here" time is a different thing)

**Time read**:
How long the reader has actually spent reading a reading, shown on library rows ("read here") and summed in the library's stats. It counts only while the reading is in front of the reader and they are plausibly reading: it pauses the moment the reader switches away, and a quiet stretch counts no longer than the text in view should take to read, so a careful read of a dense page still counts while a reading left open does not. Listening counts too: while read-aloud plays, time keeps counting. It describes the reader, never the text.
_Avoid_: reading time, estimated reading time (that describes the text), session length, time open

**Highlight slot**:
One of one to ten ordered, numbered presets (short name, one color choice, zero or more highlight tags) that quick highlight creation copies from. The reader adds, removes, and reorders slots; a new slot starts as a copy of the default slot's color and tags, unnamed; a slot's number is its position, so reordering changes which number (and which digit) names it. A slot is configuration, not a live relation: editing, moving, or removing a slot never changes historical highlights. Applying a slot to an existing highlight swaps slots: the color is replaced, the old slot's highlight tags leave when the highlight clearly carries exactly one other slot (its color and all its tags), and the new slot's tags join; tags the reader added stay, and when the old slot can't be told, nothing is removed. Making a new slot from an open highlight applies it to that highlight once, when the reader finishes editing the slot — still a copy, never a link. The default slot is an explicit choice of a particular slot — it follows that slot when it moves, applying another slot never rewrites it, and removing the default slot makes slot 1 the default. There is always at least one slot; an unnamed slot reads by its number and color ("Slot 6 · Neutral"). The color choice is either a named fill or a custom color snapshot — the reader-chosen hex stored verbatim on the slot and copied onto each highlight at creation — and the slot remembers its hex even while a named fill is active, dormant until Custom is chosen again; highlight records keep no dormant hex (a named pick on a highlight clears its snapshot — the slot is the memory home). The painted tint is always derived for the active theme (ADR 0008), so the snapshot stays independent of the mutable slot. The slots are THE color vocabulary everywhere a highlight's color is chosen: the annotation panel's color & tags row (the legend names both effects — applying a slot also swaps in its tags), the review color dialog, and the selection toolbar all render the same slot pills, in slot order — the default fill's label reads "Neutral" (the schema id stays "default"; slot 1's shipped name stays "Default"), so no pill and slot share a label.
_Avoid_: color preset, palette, quick color (the slot carries tags and a name, not only a color), color picker (the pills are the picker)

**Selection toolbar**:
The floating actions over a finished selection — framed as one save action ("Save highlight as:") across the slot pills, plus New slot ("+", which saves the highlight at once and then opens the new slot for editing) and Highlight + note. It appears on pointer-up, never mid-sweep, and a fresh pointerdown dismisses it — chrome never survives into a new gesture. Enter from the reading context commits the default slot; a slot tap commits its slot.
_Avoid_: popover, annotation panel (that is the dialog on an existing highlight), highlight toolbar

**Block stepping**:
A way of moving through a reading one block at a time from the keyboard — every paragraph, heading, list item, quotation paragraph, code block, or figure caption is a stop; hidden blocks are skipped. One key turns it on and off; turning it on starts at the first block fully in view, and turning it off leaves the reader's place where it is. Whether it is on is a device setting. It works in both reading modes: stepping past the last block on a page turns the page, and in scrolling it brings the next block fully into view — by default a screenful at a time (stepping past the bottom of the screen brings the next block in near the top, past the top near the bottom), or, if the reader chooses, always to the middle of the screen; that choice is a device setting too. A block split across pages is one block shown on both: stepping forward onto the new page lands first on its rest at the top, and stepping back lands on its start; while read-aloud is on, stepping passes over the rest, so every step moves speech. Stepping moves keyboard focus, so a screen reader reads each block as it arrives; a plain click on a block moves there too. With read-aloud, speech starts from the current block and the block marker follows the block being spoken; stepping moves where speech is. It pauses in the correction view, which has its own keys, and resumes on leaving. With nothing selected, the highlight keys act on the current block: a digit is a slot tap on the whole block, H uses the default slot, N is Highlight + note (unless there is a current highlight, whose note N opens instead), and Enter selects the block's text under the selection toolbar. On a block that already carries a highlight, Enter opens that highlight's annotation panel instead (the first, when there are several), and a digit applies its slot to a highlight covering the whole block; a block highlighted only in part refuses the digit, so a phrase is never recolored by accident. Turning the page with a page key makes the new page's first block the current block, whichever way it turned (except while read-aloud is on, when the marker stays with speech).
_Avoid_: focus mode (focus means keyboard focus), block cursor, line focus, reading ruler

**Current block**:
The block that block stepping is on. It is position, not an annotation, and never more than one block.
_Avoid_: selected block (a selection is text the reader chose), active paragraph

**Block marker**:
The vertical bar beside the current block's left edge that shows where block stepping is; it is the current block's visible keyboard focus.
_Avoid_: ribbon (the progress ribbon is a different thing), focus ring, cursor

**Layout window**:
One of the stretches a long reading without chapters is laid out in, a handful of pages at a time. Its edges are invisible to the reader: text flows across them exactly as within one, so a window's edge never ends a page early, starts a page, or hands off a chapter.
_Avoid_: chunk, tile, page range

**Reader bar**:
The row at the top of the reading view holding the way back, the reading's title (with Reading details beside it) and the reading tools — Contents, Highlights and notes, read-aloud, the reading-mode toggle and full-page reading. Reading tools live with the reading; Settings does not: its gear stays in the app's header on every surface, the Reader included, and the bar shows its own only in full-page reading, where the header has left. Its look is the reader's choice: on the page (the default — the reading area's own ground, the title and the tools aligned with the text column) or on a bar matching the header.
_Avoid_: header (that is the app's), toolbar, reading controls (as a place)

**Slot hold**:
Holding a slot's digit (1–9, with 0 for slot 10) while sweeping a pointer selection; the slot arms and the release creates the highlight with it. Release order of digit and pointer does not matter; Escape during the sweep cancels. A release with no pointer gesture between press and keyup is not a hold — that is a slot tap.
_Avoid_: number shortcut, hotkey highlight (when meaning the pointer gesture)

**Slot tap**:
Pressing and releasing a slot's digit to pick that slot, wherever a slot can be picked by its pill. With the selection toolbar showing a valid selection and no pointer gesture between press and release, the highlight is created with that slot immediately, riding the same creation path as the pills; in the annotation panel, the slot is applied to the open highlight exactly as its pill applies it, and the panel stays open. A modified release is not a tap; an Escape-cancelled hold never tap-creates.
_Avoid_: number shortcut, hotkey highlight

**Undo grace**:
The short window after a creation during which Escape deletes the just-created, unedited highlight. It opens as soon as the highlight is on the page, even while it is still being saved. Retired by an edit, an open dialog, or a newer creation; it survives scrolling and new selections.
_Avoid_: undo timer, auto-dismiss (that is the toolbar leaving)

**Current highlight**:
The one highlight the reader's attention is on outside the annotation panel: the highlight just made, the highlight highlight stepping landed on, or the highlight on the current block. It lasts until the reader does something else — a new selection, a page turn (in scrolling, the highlight leaving the screen), a step, another creation, or opening any panel — and has no timer. With nothing selected, N opens its annotation panel with the note ready to write, ahead of creating anything new. Unlike the undo grace it survives an edit and makes nothing deletable.
_Avoid_: selected highlight (a selection is text the reader chose), last highlight, active highlight

**Escape ladder**:
Escape acts on the topmost layer only: the open dialog dismisses (saving), then a highlight being adjusted returns to its original passage, then a refusal shown over a selection clears, then the undo grace fires, then the fresh selection toolbar clears its selection, then an armed slot hold cancels, and only then does full-page reading end. Escape is never a blanket delete.
_Avoid_: Escape deletes the highlight (as an unqualified description)

**Footnote reference**:
The publisher's marker inside the text (such as "1", "[2]", "*") that leads to its footnote. The marker keeps the publisher's own wording and stays part of the article's text, but it is never spoken by read-aloud.
_Avoid_: citation (a footnote need not cite anything), superscript (a presentation, not the concept)

**Footnote**:
The note a footnote reference leads to, collected in the article's notes at its end, with a return to the reference. Text becomes a footnote only when it sits in the publisher's notes; when in doubt, it stays in the body where the publisher put it.
_Avoid_: endnote (same thing to the reader), reference (that is the marker)

**Footnote excursion**:
A trip from a footnote reference to its footnote and back. Not reading progress: the reading position stays at the reference until the reader returns or reads on from the notes themselves, and reaching the notes never finishes the article.
_Avoid_: jump (as a noun), navigation (too general)

**Correction**:
One change the reader makes to how an article was processed — giving a block a different type, moving words across a block boundary, splitting, merging, hiding a block, or renaming a heading (made in Contents review). Corrections sit on top of the article as it was ingested, which is never overwritten: each can be undone on its own, and the original can always be restored.
_Avoid_: edit (that is changing a note or highlight), repair (that is the app reprocessing a PDF), fix. Distinct from marking an article finished or unfinished by hand, which older code also calls a correction.

**Correction view**:
The way of viewing an article while making corrections, entered and left like the reading-mode toggle without losing the reader's place. Always a scrolling column with block boundaries visible. Not a reading mode: read-aloud is unavailable here — the transport bar is gone, and speech that was playing is paused on entry and stays paused on return.
_Avoid_: edit mode, editor

**Hidden block**:
A block the reader has hidden by correction: gone from reading, read-aloud, and reading time, but still shown dimmed in the correction view so it can be brought back. Never deleted. Dismissing an unsupported-content notice while reading is the same act — that block becomes a hidden block, one at a time — and the article's own disclosure of what could not be processed stays.
_Avoid_: deleted block, removed content, dismissed notice (as a separate state)

**Reprocessing**:
Running an existing article through ingestion again — re-fetching its address, or the reader choosing the original file again — so it gains what ingestion has since learned. Always the reader's explicit choice, previewed before it applies; never automatic. The reader's corrections are re-applied, and any that no longer fit are listed, never dropped silently.
_Avoid_: re-import (that is library import), refresh, sync

**Ingest evidence**:
What ingestion recorded about an article's or a book's source to support later derivations — the PDF outline's chapter entries, the outline entries that could not be placed on any of the article's text (kept so a publisher's entry is never lost without trace), the pages whose reading order is uncertain. A PDF added as a book keeps its evidence about the whole file (such as the unplaced outline entries) on the book. Belongs to the source, not the reader: reprocessing re-derives it from the fresh ingest and never carries the saved copy over, while the reader's own choices (tags, display title, added date) are carried over.
_Avoid_: metadata (that is what the reader sees and can override), cache (it is not re-derivable without the source)

**Font tier**:
The headings of a PDF set at one type size, ranked against the other sizes to decide heading levels when the outline does not: the largest tier that recurs across pages is level 2, the next level 3, and so on, down to level 4. A size seen on one page only, such as a title page, is not a tier of its own and never pushes the chapters down a level. Where the outline levels some headings, the tiers line up with it. No level is skipped: a heading sits at most one level below the heading it falls under. Headings set at many recurring sizes, as a newspaper sizes headlines to fit, form no hierarchy and all stay level 2. Tiers decide a heading's level, never whether a line is a heading.
_Avoid_: heading style (a PDF exposes sizes, not styles)

**Reading order**:
The sequence in which a document's text is meant to be read — down each column, then on to the next column or the next full-width element, then the next page. For a laid-out document such as a PDF, ingest works it out from where the text sits on the page, never from the order the file happens to store it in; text is never presented woven across columns.
_Avoid_: content order, stream order (that is how the file stores text), layout order

**Embed card**:
What the article shows in place of embedded content from another service — a video, a social post — captured when the article was added: what it is, who made it, its text or title, and a way to open the original. Nothing from the other service is loaded while reading. A card that could not capture the content says so on itself.
_Avoid_: embed (for what the reader sees), widget, player, preview

**Back-up reminder**:
The calm note at the top of Library that asks a reader whose library lives only in this browser to export a backup. It appears only when a backup matters — the library has grown since the last export, or time has passed — never on a reader's first day and never while reading. "Not now" snoozes it; a finished library export resets it.
_Avoid_: backup nag, backup alert, sync prompt (there is no sync)

**Contents entry**:
One row in the reader's Contents: a heading within the article that is open, the single top row that returns to its start (labeled "Top of chapter" when the article is a chapter of a larger work, since it never leaves that chapter for the work's beginning), or a chapter: one of the book's chapters when the open article is a chapter of a book, or one of the article's own chapters when it carries them. A book's Contents lists its chapters in book order with the open chapter's headings nested beneath it; other chapters show only their title, and a chapter that did not import is left out. The open chapter's own row is its top row. An article that is not a book but carries its author's own chapters (from a PDF outline or the publisher's index) lists those chapters in order, every one with its headings nested beneath it; a chapter's row stands for its own printed heading, and headings before the first chapter stay at the top level. Chapters that are only the article's headings, and reading parts, never add rows. Choosing a chapter opens it at its start, never at the reader's saved place in it — Contents shows where things are, while the Library's chapter rows are where reading resumes. Choosing a heading brings it into view just below the reader bar when scrolling; in pages it turns to the page holding the heading and marks it there — page breaks never move to suit a jump, and only a chapter's start is sure to begin a page. The reader's current place is marked on one row only: the heading they are in, or the chapter they are in before its first heading. In pages, the page after a jump counts as the place jumped to, even when an earlier section starts higher on the same page; turning the page returns to the usual rule. Every entry stays in the list at once, fully expanded, however many there are.
_Avoid_: section (when meaning the row rather than the text it leads to), chapter handoff (choosing a chapter is a jump, not the turn at a chapter's edge)

**Book**:
A work read as ordered chapters, held together in the library as one item with one cover and one book progress. A book is made from an EPUB, or from a PDF the reader chose to add as a book. Whether something is a book is decided when it is added, never guessed from its length or genre.
_Avoid_: collection (for the book itself), volume

**Chapter**:
One part of a book, with a fixed place in the book's order. A chapter is an article in its own right: it is read, highlighted and annotated like any article.
_Avoid_: section (for the part of a book)

**Cover**:
The picture that stands for a book on the shelf: the cover the EPUB declares, or the first page of a PDF book. When there is neither, it is a typeset cover showing the title and author. A reader can choose their own picture in the book's Reading details and crop it to the cover shape; it shows in place of the book's own cover, which is kept so the reader can go back to it. A cover is never fetched from the web.
_Avoid_: thumbnail, artwork

**Shelf**:
The library's wrapping rows of book covers, in the Books section. In Unfinished it holds the unfinished books; in All, every book. The reader chooses the size of the covers from a few steps, and can show books as rows instead; both are choices made per device.
_Avoid_: gallery, carousel

**Book progress**:
How much of a book's text has been read: the finished chapters plus the place in the current chapter, as a share of the whole book's text. It does not change with type size, and it is the same figure in the library and in the reader.
_Avoid_: chapters finished (the earlier measure), page of book

**Page footer**:
The line under the page in paginated reading, aligned with the text column like a book's foot: the section the page is in at its start edge and the page indicator at its end edge. It sits in the band below the page that no text enters, so it never takes page height. On phones it is the page indicator alone, centered between the page-turn arrows; it steps aside on pages that carry the end-of-chapter or end-of-article controls, and while the read-aloud controls are up.
_Avoid_: status bar, orientation row (its former place under the reader bar)

**Progress measure**:
What the reader's page indicator shows: page in chapter, chapter in book, book progress, or pages left in the chapter. An article that is not part of a book has no chapter measures. The reader steps through the measures by pressing the indicator or chooses one in Settings, and the choice is kept per device. Never a time remaining: reading time describes the text, not the reader.
_Avoid_: progress mode, progress format

**Contents review**:
An optional step before a PDF or EPUB is saved. It shows the Contents the document will have, and lets the reader rename headings, change their levels, take them out of the Contents or turn a line into one. For a book, the reader can also choose where chapters begin, merge a chapter into the one before it, or leave a chapter out. It is suggested when headings are uncertain and never required. Heading changes are saved as corrections (ADR 0023), so they can be revisited later in the correction view.
_Avoid_: import review, finalize, chapter review (as a separate step)

**Book page**:
The page for one book, opened from its cover on the shelf. It shows the book's cover, its book progress, its chapters (each with its own progress) and the book's actions. Reading resumes from the cover itself; the book page is where the reader looks after the book as a whole.
_Avoid_: book details (that is Reading details for a book), book view

**Printed pages**:
A PDF's own pages, shown as they were laid out — for documents such as magazines whose design is part of the reading. A way of viewing a PDF article alongside its text, never in place of it: the text is always there to read in pages or scrolling, and the reader switches between them without losing their place. Not a reading mode. When adding a PDF the reader can choose to open it in printed pages; it is never chosen for them. Highlights belong to the text and show in both; one that cannot be placed exactly on a printed page says so rather than being drawn somewhere approximate. Keepbook keeps the PDF file only while printed pages are on, and it travels with the article in export and sync; printed pages can be turned on later by choosing the same file again. Corrections change only the text — printed pages always show the document as printed. A page drawn at lower detail to fit the device's memory, or not drawn at all, says so on the spot; the other pages carry on. A PDF with no text (a scan) is still refused, not shown as pages alone (ADR 0027).
_Avoid_: original view (the original is the source the reader can open, or the article before corrections), page view, facsimile, pages (that is paginated reading)
