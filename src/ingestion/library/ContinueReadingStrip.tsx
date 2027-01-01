// src/ingestion/library/ContinueReadingStrip.tsx
// Plan 08-03 Task 2 — ContinueReadingStrip (D8-09, D8-10, D8-12). Spare
// section above the main library list showing the most-recently-OPENED
// UNFINISHED articles (every one since issue #242). Mounted only when the unfinished set is non-empty
// (returns null otherwise — spare chrome per UI-SPEC §ContinueReadingStrip).
//
// Compact responsive resume cards: native title links cover each surface,
// with progress and an independent mark-as-read action for articles.
// Books retain their chapter-specific resume link and aggregate progress.
//
// Substrate (D-05 grapheme offset):
//   - `loadAllLocations()` (Plan 02) returns ALL persisted LocationRecords
//     (Zod-validated per row — STATE-04 corrupt-row drop).
//   - For each article, the latest matching location is found by articleId
//     (max savedAt per articleId — D8-10 "recently-read = opened").
//   - `progress = location.graphemeOffset / total` where `total =
//     graphemeClusters(normalizeText(article), article.lang).length`.
//   - Filter: membership is an in-progress check on the ONE policy module
//     (readingState.ts — D14-20); entries keep `lastOpened !== null` and
//     the entry's own progress ratio for the hairline.
//   - Sort: `savedAt` descending (most-recently-opened first — D8-10).
//   - Slice: cap 3 (D8-09 calm lower end) — removed by issue #242.
//
// Plan 12-05 Task 2 (D12-02): the strip now shows ONE book-level entry per
// in-progress book — "BookTitle — Chapter N of M" linking to the D12-07
// resume chapter, with the D12-03 chapters-finished hairline. CHAPTER
// articles never emit their own strip entry (filtered from the standalone
// fold via ingestionMeta.bookId); standalone article entries are unchanged.
// The mixed sort key stays `savedAt` descending — a book entry's key is its
// resume chapter's location savedAt (the most recent reading activity in
// the book), so books and articles interleave by genuine recency.
//
// Plan 14-01 Task 3 (D14-20): the membership DECISIONS (article + book)
// now route through readingState.ts (articleReadingState/bookReadingState
// !== "in-progress") — behavior identical to the old ratio gates; the
// surface, copy, and DOM are untouched (Phase 16 owns the redesign).
//
// Quick 260909-ahy — the strip used to re-derive via its own whole-library
// load keyed on a refreshKey prop (stale-while-revalidate: previously-
// derived entries kept rendering while the reload was in flight).
//
// Issue #3 — that duplicate load is GONE. The strip is now a pure
// derivation over the ONE LibrarySnapshot (passed down from LibraryView's
// useLibrarySnapshot mount): the entries memo recomputes only when the
// snapshot identity changes, so an invalidation reload keeps the stale
// entries mounted until the fresh snapshot lands — the same
// stale-while-revalidate behavior, with the fold copies (latest-location,
// grapheme totals) deleted behind the module. The strip renders null while
// not ready (initial load or load failure — the fail-quiet spare-chrome
// discipline) or when the unfinished set is empty.
//
// Issue #67 (locked IA, variant A) — the rail card slims to the resume
// essentials: the title link (stretched, native navigation), the book
// "Chapter N of M" line, and "% read" + hairline. The author line and the
// strip-level mark-read button are GONE — curation lives in the row action
// clusters (one arrangement, the locked vocabulary); the strip carries
// zero keyboard stops beyond the resume links themselves.
//
// Issue #82 (decision #68) — the derivation MOVED to ./resumeTarget (the
// ONE shared resume-target derivation: the shell header's Read
// destination consumes the same entries' first). This component keeps
// only the rail-specific concerns: the ready gate, the D8-09 cap of 3
// (removed by issue #242), and the card rendering. Membership, book-awareness, and sort live in
// exactly one place now.
//
// Issue #241 — Continue reading is a library section: LibraryView owns its
// heading (with the count), the ready gate, and the search/tag narrowing
// (the section ignores the view), and hands this component the entries to
// show. It renders the cards only.
//
// Issue #242 (CONTEXT.md "Continue reading") — #67's slim card is reversed:
// every in-progress reading gets a card (no cap — LibraryView passes them
// all), and each card carries enough to recognize it at a glance: the full
// title (clamped to three lines visually only — the link's text and its
// accessible name stay whole), the effective author, the Source (the
// articleSource derivation the Source order uses) or, for a book, "Chapter
// N of M" beside a small cover, the % read over its hairline, and when it
// was last read (formatLastRead). Still one stretched link per card and no
// other keyboard stop. The cards keep a fixed width and run sideways in a
// scrolling row on wide screens; under 640px they stack, full width (app.css).
//
// Issue #259 (CONTEXT.md "Continue reading", "Mark unread") — #67's
// links-only card is partly reversed: each card gets a ⋯ menu (the shared
// OverflowMenu) with Mark finished and Mark unread, one extra keyboard stop
// per card, accepted so a reader can say "I'm done with this" or "I haven't
// really started this" where the reading is. Either write takes the card
// out of Continue reading; focus then moves to the neighboring card's ⋯
// (the following one first), or to the page heading when none is left.
// Curation beyond reading state (Add to list, Remove, Reading details)
// still lives in the row action clusters.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { OverflowMenu } from "../../ui/OverflowMenu";
import { captureRowNeighbors, connectedNeighbor, type RowNeighbors } from "../../ui/rowNeighbors";
import { ReadingStateMenuItems } from "./ReadingStateMenuItems";
import { ProgressHairline } from "../../reader/ProgressHairline";
import { percentRead } from "./readingState";
import {
  effectiveAuthor,
  effectiveBookAuthor,
  effectiveBookTitle,
  effectiveTitle,
} from "./effectiveMetadata";
import { articleSource } from "./libraryOrder";
import { formatLastRead } from "./formatDate";
import { BookCover } from "./BookCover";
import type { ResumeTargetEntry } from "./resumeTarget";

/** A card's reading-state write (issue #259). */
type CardWrite = (entry: ResumeTargetEntry) => Promise<void>;

const CARD_SELECTOR = ".continue-reading-row";

/**
 * ContinueReadingStrip — a card for every entry LibraryView chose (the ONE
 * shared resume-target derivation, narrowed by the search and tag).
 */
export function ContinueReadingStrip({
  entries,
  onMarkFinished,
  onMarkUnread,
}: {
  entries: readonly ResumeTargetEntry[];
  onMarkFinished: CardWrite;
  onMarkUnread: CardWrite;
}) {
  const now = new Date();
  // Issue #259 — the card a landed write is taking away, with its
  // neighbors captured at that moment; once the card is gone (the snapshot
  // reload re-derived the entries), focus moves on instead of dropping to
  // the page.
  const leaving = useRef<{ card: Element; neighbors: RowNeighbors } | null>(null);
  useEffect(() => {
    const pending = leaving.current;
    if (pending === null || pending.card.isConnected) return;
    leaving.current = null;
    const neighbor = connectedNeighbor(pending.neighbors);
    const target =
      neighbor?.querySelector<HTMLElement>(".overflow-menu-trigger") ??
      document.querySelector<HTMLElement>("main h1[tabindex]");
    target?.focus();
  }, [entries]);
  const onDone = (trigger: HTMLButtonElement) => {
    const card = trigger.closest(CARD_SELECTOR);
    if (card !== null)
      leaving.current = { card, neighbors: captureRowNeighbors(trigger, CARD_SELECTOR) };
  };
  const cardProps = (entry: ResumeTargetEntry) => ({
    entry,
    now,
    onMarkFinished: () => onMarkFinished(entry),
    onMarkUnread: () => onMarkUnread(entry),
    onDone,
  });
  return (
    <ul className="continue-reading">
      {entries.map((entry) =>
        entry.kind === "article" ? (
          <ContinueReadingCard
            key={`a-${entry.article.id}`}
            {...cardProps(entry)}
            // Plan 17-02 (D17-09) — the ONE effective name.
            title={effectiveTitle(entry.article)}
            author={effectiveAuthor(entry.article)}
            where={articleSource(entry.article).name}
          />
        ) : (
          <ContinueReadingCard
            key={`b-${entry.book.id}`}
            {...cardProps(entry)}
            title={effectiveBookTitle(entry.book)}
            author={effectiveBookAuthor(entry.book)}
            // D12-06 — the book's own TOC numbering of the resume chapter.
            where={`Chapter ${entry.ordinal} of ${entry.total}`}
            cover={<BookCover book={entry.book} />}
          />
        ),
      )}
    </ul>
  );
}

function ContinueReadingCard({
  entry,
  now,
  title,
  author,
  where,
  cover,
  onMarkFinished,
  onMarkUnread,
  onDone,
}: {
  entry: ResumeTargetEntry;
  now: Date;
  title: string;
  author: string | undefined;
  where: string;
  cover?: ReactNode;
  onMarkFinished: () => Promise<void>;
  onMarkUnread: () => Promise<void>;
  onDone: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <li className={`continue-reading-row${cover ? " continue-reading-row-book" : ""}`}>
      {/* The cover is decorative beside the title (BookCover: empty alt,
          typeset cover hidden from AT). */}
      {cover && <span className="continue-reading-cover">{cover}</span>}
      <div className="continue-reading-body">
        {/* The stretched title link IS the card (native navigation); for a
            book it resumes the D12-07 last-read chapter. */}
        <a
          className="library-card-link continue-reading-title"
          href={`#/article/${entry.articleId}`}
        >
          {title}
        </a>
        {author && <p className="meta continue-reading-author">{author}</p>}
        <p className="meta continue-reading-where">{where}</p>
        <div className="continue-reading-progress">
          <p className="meta">
            {percentRead(entry.progress)}% read ·{" "}
            <time dateTime={entry.lastOpenedAt}>{formatLastRead(entry.lastOpenedAt, now)}</time>
          </p>
          <ProgressHairline progress={entry.progress} />
        </div>
      </div>
      {/* Issue #259 — the card's ⋯ menu: Mark finished, Mark unread. */}
      <OverflowMenu
        label={`More actions for ${title}`}
        className="continue-reading-more"
        triggerClassName="continue-reading-more-toggle"
      >
        {({ choose }) => (
          <ReadingStateMenuItems
            title={title}
            book={entry.kind === "book"}
            onMarkFinished={onMarkFinished}
            onMarkUnread={onMarkUnread}
            choose={choose}
            onDone={onDone}
          />
        )}
      </OverflowMenu>
    </li>
  );
}
