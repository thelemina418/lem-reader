# Study and review: agreed design

Status: agreed with the owner on 2026-12-27. All four batches are implemented. Terms follow [CONTEXT.md](../../CONTEXT.md), which changes with the batch that ships each behavior.

The owner reads heavily from the keyboard in Block stepping and wants to use Keepbook for research: review highlights in full, study a quote in its context, and carry quotes into a writing tool.

## Batch 1: fixes

- One surface answers a key. A press the annotation panel or Highlights and notes answers never also reaches the page.
- In Highlights and notes, C copies and D or Delete deletes the focused entry.
- On a highlighted block, Enter opens its annotation panel. A digit changes the slot only when the highlight covers the whole block.
- Applying a slot swaps out the old slot's tags when the highlight clearly carried one, and keeps the reader's own.
- A page-turn key in Block stepping selects the new page's first block, both ways.
- Escape on an overlap refusal clears the refusal; it never deletes the highlight.
- "Copied" floats over the Copy button and takes no room in the row.
- The page behind a covering dialog doesn't scroll.
- The reading mode switch keeps the way back and the title the same, and never blanks the text.

## Batch 2: Highlights and notes

- **Room.** The text column may slide toward the inline start so the panel fits beside it. Its width never changes, so nothing repaginates. That reaches down to about 1,060px of window in scrolling and 1,150px in pages; below that, the sheet. This amends [ADR 0025](../adr/0025-highlights-and-notes-docks-in-the-margin.md).
- **Books.** A chapter row at the top opens the chapters with their counts, and "Whole book" lists everything under chapter headings. The panel opens on the current chapter. Choosing a chapter there never moves the reading; choosing an entry does.
- **Ticks.** One per listed highlight, in its color, down the panel's edge. Longer ticks have notes; outlined ticks are on this page.
- **Cards.** Plain text in full, with no highlight fill. A small slot-colored marker, then the note and tags. A remembered device setting offers a compact list. Activating a card goes to the passage; Copy and Edit are quick actions, also in a context menu.
- **Types.** Icons with counts replace the tabs: Highlights, With notes, Article notes, Bookmarks. Empty ones are hidden. With none pressed the list shows everything.
- **Filters.** Slot buttons, where a slot matches the reading's highlights by all its tags, or by color when it has none. Other tags sit behind one Tags button.
- **Copying.** C copies the plain passage. Shift+C copies a Markdown blockquote with author, title, link, and note.

## Batch 3: bookmarks and skipped sections

- **Bookmark.** A saved place with an optional note, attached to a block. S adds one at the current block, or the first block in view; on a bookmarked block it opens that bookmark. A reading can have several. They show in the margin and are listed in Highlights and notes, which can also add one.
- **Skipped section.** A stretch in the middle of a highlight that isn't part of it. While adjusting, X adds one with its own two handles, and there can be several. It stays one highlight with one note. The skipped words stay readable with no fill, joined by a dotted line, and copies show "…". Another highlight can't sit inside one.
- Both travel in export and import. Older backups still import.

## Batch 4: Settings, Reading details, and the look

- **Corners.** Square everywhere, slot circles excepted.
- **Settings.** Eight groups, one shown at a time (Text, Theme, Pages, Keyboard, Highlights, Read-aloud, Library, Your data), with search. It opens at the side without dimming the page and reopens on the last group. On phones the groups are a scrolling row.
- **Reading details.** Compact rows edited in place, with Save and Cancel. Reset shows only on changed values. Reprocessing and printed pages fold under "Source and repair".
- **Page height.** The top inset goes from 24px to 8px and the footer from 48px to 32px. Phones and touch screens keep the 48px footer, where the page-turn buttons and other 44px targets sit.
