# Layout windows are invisible: pages flow across window edges

A long reading without chapters (over the whole-reading bound of 256,000 characters or 2,048 rows) is laid out in **layout windows** of at most 32 blocks or 8,000 characters, so that opening it stays fast. Until now each window was paginated on its own and always began a fresh page, so every window edge ended the page before it early. In a long PDF such as *In Defense of Marxism* that left a near-empty page every few pages. We decided that window edges must be invisible: the first page of a window continues filling the last page of the window before it, so the pages are the same as if the reading had been laid out in one pass.

We chose this because a page that stops halfway for no reason the reader can see works against stable, predictable orientation, which is Keepbook's core value. Page breaks should come from the text, never from how the engine divides its work.

## Considered options

- **Larger windows** (rejected): gaps come less often but don't go away, and the bound exists to keep opening fast.
- **Move window edges to section headings where possible** (rejected as the fix, though it may ship first as a partial improvement): long sections still need edges in the middle, and headings in a PDF are often wrongly detected (dates, salutations).
- **Split long readings into chapters** (complementary, not a fix): it helps readings with a real chapter structure, but a long reading without chapters still has to look right.

## Consequences

- Windows are no longer laid out independently. Laying out a window depends on where the window before it ended, so jumping deep into a reading has to work out the earlier windows' page ends, or settle them once the jump lands, without the reader's page visibly reflowing.
- A window edge never starts a page, never ends a page early, and is never a chapter handoff.

## Addendum: how edges are made invisible (issue #213)

Window edges move to page starts as windows are laid out. A window that has a following window of the same kind never shows its last page. That page's start becomes the window's edge, and its text joins the following window, which lays it out again from that page start and keeps filling the page. Because layout only ever restarts at a page start, the pages match a single pass over the reading. A window with only one page joins the following window entirely. The edge between the main text and the notes stays where it is: body and note rows never share a page, in a single pass too.

- The moved edges are kept only while the reading is open. A window whose edge moved is laid out again over the same text it had when its edge was found, so it gives the same pages and the edge stays put. A new font, size or viewport moves the edge again the next time the window is laid out.
- A deep jump (opening at a saved place, a Contents jump, a search result) starts the chain at the start of the window it lands in: that page starts where the window starts, and every edge after it is invisible. Turning back past that start lays out the window before it and moves the edge to that window's last page start. The reader lands on the page that now holds the passage they turned back from, so a few lines they have just read can appear again on that one page. The page on screen is never reflowed while it is being read. Earlier windows are not laid out ahead of a deep jump, because laying out every earlier window would make opening slow.
- When the overflow check moves the end of a window's last shown page onto a new page, that new page also joins the following window instead of standing as a short page at the edge.
