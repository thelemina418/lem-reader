# Highlights and notes docks in the margin, never reflowing the reading

Highlights and notes used to be a modal sheet that dimmed the reading, so studying annotations meant open, jump, close, reopen. We decided that where the margin has room, it sits **in the margin band beside the reading column** — the band margin notes use — without dimming or blocking the reading, and stands in for the margin notes while it is there (it shows the same notes). The reading column never moves and nothing repaginates when it opens or closes. Only when the band is too narrow does it open as the modal sheet, and only when the reader asks.

We chose this because stable spatial orientation is Keepbook's core value: a page that shifts under the reader's eyes every time a tool opens works against it, and repaginating on each open and close would spend the responsiveness budget on chrome.

## Considered options

- **A sidebar that narrows the reading column** (rejected): costs a repagination on every open and close, and moves the text the reader was looking at.
- **A non-modal overlay over the reading** (rejected): on mid-width windows it covers the text it is meant to be read beside.
- **Keep the modal sheet everywhere** (rejected): review becomes a loop of opening and closing, and the reading is hidden while the list is open.

## Consequences

- Whether it sits open is a device setting. When the window narrows below the band it needs, it leaves quietly (the margin notes have no room either) and returns with the room; it is never turned into a sheet the reader did not ask for.
- The annotation panel's note editor also lives in the margin band, so while Highlights and notes is docked the annotation panel opens inside the entry instead — still one editing session.
- Deleting a highlight happens in the annotation panel again (with the in-place confirmation for noted highlights), not from a list button — reversing #175's Delete in the list: rows keep one secondary action, and the panel is reachable from the row.
- Being non-modal, it is a labelled region with its own focus route (a key into it, F6 between it and the reading, Escape out), not a focus-trapping dialog.

## Addendum: the column slides to make room (2026-12)

At the default reading width the band is wide enough only from about 1,350px of window, so on a laptop the panel usually opened as the dimming sheet. The owner decided the text column may **slide toward the left edge** while the panel is docked. The column's width never changes, so nothing repaginates and no line breaks differently; only its position moves. This replaces "the reading column never moves" above. Narrowing the column stays rejected for the reason given there.

- It slides only as far as the panel needs, and never past the page's own inset. With the default measure that reaches down to about 1,060px of window in scrolling and 1,150px in pages, where the previous- and next-page buttons keep their places beside the text. Below that, the sheet.
- The reader bar's title and tools, the page footer and the chapter links follow the text. The way back stays where it is.
- The panel may browse a book's other chapters. Browsing never moves the reading; choosing an entry does.
- D or Delete on a focused entry deletes it by the annotation panel's own rule (a noted highlight confirms in the panel). This softens the consequence above about deleting from the list: there is still no Delete button on an entry that can be located.

## Addendum: the annotation panel keeps off the list, and A closes it (2026-12)

In use, the annotation panel opening inside its entry hid the list the reader was working from. It now treats the docked panel's edge as the edge of the window: it opens in the other margin, or above or below the passage, and beside the entry when the passage isn't in view. This replaces "opens inside the entry" above.

A closes Highlights and notes as well as opening it, from the reading or from the list; F6 is the key that moves between them. A click on the empty page beside the text also closes it. A click in the text does not: selecting and opening highlights with the list alongside is what it docks for.

See [Study and review](../specs/study-and-review.md).
