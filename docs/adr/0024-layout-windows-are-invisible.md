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
