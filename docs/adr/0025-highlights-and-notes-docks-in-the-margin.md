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

## Addendum: the column may slide to make room (decided 2026-12, not yet built)

At the default reading width the band is wide enough only from about 1,350px of window, so on a laptop the panel usually opened as the dimming sheet. The owner decided the text column may **slide toward the inline start** when the panel opens, down to about 1,100px of window. The column's width never changes, so nothing repaginates and no line breaks differently; only its position moves. This replaces "the reading column never moves" above. Narrowing the column stays rejected for the reason given there. See [Study and review](../specs/study-and-review.md).
