import type { CanonicalArticle } from "../../content/types";
import type { CompletionRecord, LocationRecord } from "../../content/schema";
import { ReadingStateButton } from "./ReadingStateButton";
import { SourceBadge } from "./SourceBadge";
import { articleReadingState } from "./readingState";
import { RowProgress, RowTags } from "./RowAnatomy";
import { EditIcon } from "../../ui/icons";
import { OverflowMenu } from "../../ui/OverflowMenu";
import { ReadingStateMenuItems } from "./ReadingStateMenuItems";
import { effectiveTitle, effectiveAuthor, videoDuration } from "./effectiveMetadata";

/** h2 (the default) through h5 — see LibraryRowProps.headingLevel. */
export type RowHeadingLevel = 2 | 3 | 4 | 5;

interface LibraryRowProps {
  /** The article this row represents. */
  article: CanonicalArticle;
  /**
   * Optional reading-location record for this article (used to compute the
   * per-row progress hairline + the Finished mark). Absent on first open or
   * when no location has been persisted for this article.
   */
  location?: LocationRecord;
  /** Shared correction; independent of the saved passage used by the hairline. */
  completion?: CompletionRecord;
  /**
   * The article's normalized-text grapheme total (Issue #3 — the ONE fold
   * lives in the LibrarySnapshot module; callers read it from
   * `snapshot.totalsByArticleId`, so this row never re-runs the
   * Intl.Segmenter pass itself).
   */
  total: number;
  /**
   * Optional remove-trigger handler. When present, the row's ⋯ menu carries
   * Remove (D8-13; issue #245). Plan 04 (RemoveConfirm) wires this; absent,
   * the row has no remove affordance.
   */
  onRemove?: () => void;
  /**
   * Optional edit-metadata trigger handler (Plan 17-02 — D17-01). When
   * present, the row renders the quiet Reading details pencil in the actions
   * cluster; LibraryView passes it ONLY on top-level article rows that are
   * Dexie-persisted (`ingestionMeta !== undefined` — bundled Sample fixtures
   * and book/chapter rows never do; D17-05/D17-06).
   */
  onEdit?: (opener: HTMLElement) => void;
  /**
   * Issue #246 — opens the Add to list dialog for this reading. When
   * present, the row's ⋯ menu carries "Add to list…" above Remove; the
   * ⋯ button is the opener focus returns to.
   */
  onAddToList?: (opener: HTMLElement) => void;
  onReadingStateChange?: (read: boolean) => Promise<void>;
  /**
   * Issue #259 — Mark unread (CONTEXT.md): when present, the row's ⋯ menu
   * carries it, confirmed in place. LibraryView passes it only while the
   * reading is begun (in progress or finished).
   */
  onMarkUnread?: () => Promise<void>;
  /**
   * Heading level for the row title (Plan 12-05 — BookRow chapter sub-rows).
   * One below whatever heads the row: the library's section h2 (issue
   * #241) or a group h3 under it, a book's title for its chapter sub-rows,
   * so heading order holds at every depth.
   */
  headingLevel?: RowHeadingLevel;
  /**
   * Issue #38 — the quiet "{duration} read here" meta line (the ambient
   * stats card enrichment). Undefined when the article has no accrued
   * reading time at or above one minute — the suppression IS the empty
   * state. Plain text (readingStats.timeReadLabel); no interactive
   * elements, no new keyboard stops.
   */
  timeReadLabel?: string;
  /**
   * Issue #40 — the Estimated reading time line ("about {duration} read",
   * readingStats.estimatedReadingTimeLabel). LibraryView passes it on
   * standalone article rows only; chapter sub-rows never receive it (the
   * book row carries one total). Plain text, no keyboard stops.
   */
  estimatedReadingTime?: string;
  /**
   * Issue #76 (decision #72) — this article's stored highlight count (read
   * from the ONE snapshot fold `highlightCountByArticleId`). When ≥ 1 the
   * row's ⋯ menu carries the per-article review entry: a link to the
   * URL-scoped review (#/notebook?article=<id>) with the count in its name.
   * Zero renders a disabled "No highlights" item (issue #245 — the entry
   * moved into the menu; its conditional behaviour is unchanged).
   * Book rows never receive it (chapters yes / books no — the locked entry
   * set); chapter sub-rows do.
   */
  highlightCount?: number;
}

/**
 * Issue #67 (locked IA, variant A) — the ONE row anatomy for every library
 * row (standalone article, chapter sub-row): a MAIN column (title → metaline
 * → tags → progress/Finished) plus a right-aligned action cluster
 * (issue #245: mark-read check, Reading details pencil, ⋯ more actions). The title's stretched link keeps
 * the whole surface native-navigable (the "Title-led cards" CSS layer);
 * the cluster buttons ride above it via the shared z-index rule.
 */
export function LibraryRow({
  article,
  location,
  completion,
  total,
  onRemove,
  onEdit,
  onAddToList,
  onReadingStateChange,
  onMarkUnread,
  headingLevel = 2,
  timeReadLabel,
  estimatedReadingTime,
  highlightCount,
}: LibraryRowProps) {
  const id = article.id;
  const ratio = location ? Math.min(1, location.graphemeOffset / total) : 0;
  // D14-20 — the finished decision routes through the ONE policy module
  // (readingState.ts); the ratio math above stays verbatim because the
  // progress block still needs it.
  const isFinished = articleReadingState(location, total, completion) === "finished";
  const tags = article.tags ?? [];
  // Dynamic heading element (Plan 12-05, issue #241 — see headingLevel).
  // The id contract (`title-{id}`) is identical at every level, so the
  // aria-labelledby open-link pairing is unchanged.
  const Title = (["h2", "h3", "h4", "h5"] as const)[headingLevel - 2]!;
  const title = effectiveTitle(article);
  return (
    <li className="library-row" key={id}>
      <article>
        <div className="library-row-main">
          {/* byte-stable title heading (Pitfall 8-5; h3 inside book groups).
              Plan 17-02 (D17-09): the VALUE SOURCE is the effectiveTitle
              derivation — markup shape + heading id stay byte-stable. */}
          <Title id={`title-${id}`}>
            <a className="library-card-link" href={`#/article/${id}`}>
              {title}
            </a>
          </Title>
          {/* Issue #67 — ONE metaline: author · source · duration · time
              read, all quiet p.meta items in the shared flex line (the
              .library-card-meta container; margins zeroed there). */}
          <div className="library-card-meta">
            {effectiveAuthor(article) && (
              <p className="meta library-row-author">{effectiveAuthor(article)}</p>
            )}
            {/* D8-02 source indicator + LIB-05 source link */}
            <SourceBadge article={article} />
            {/* Issue #41 (flow N3) — the video duration as text (absent for
                every non-transcript source) via the ONE duration derivation. */}
            {videoDuration(article) && (
              <p className="meta library-row-duration">{videoDuration(article)}</p>
            )}
            {/* Issue #40 — the whole-article estimate (describes the
                article, never the reader; absent on chapter sub-rows). */}
            {estimatedReadingTime && (
              <p className="meta library-row-estimate">{estimatedReadingTime}</p>
            )}
            {/* Issue #38 — the quiet "{duration} read here" line joins the
                metaline (was its own row). Absent under one minute of
                accrued time (silence is the empty state). */}
            {timeReadLabel && <p className="meta library-row-time-read">{timeReadLabel}</p>}
          </div>
          {/* D8-05 display-only tag chips on the row (no edit affordance) —
              the shared RowAnatomy piece. */}
          <RowTags tags={tags} />
          {/* Issue #67 — the progress block: "% read" + hairline while
              in progress; a quiet "Finished" chip once finished; NOTHING
              while unread (silence is the unread state) — the shared
              RowAnatomy piece. */}
          <RowProgress finished={isFinished} progress={ratio} />
        </div>
        {/* Issue #67 — the action cluster; issue #245 — the reader bar's
            family: the row's two direct actions stay visible as quiet
            glyph squares (mark finished/unfinished, then the Reading
            details pencil), and the secondary actions live in the row's ⋯
            menu (RowMoreActions below), the shared OverflowMenu the shelf's
            book actions use. One arrangement for every row kind; a row
            shows only the actions it has. */}
        <div className="library-row-actions">
          {/* Issue #17 — the direct whole-reading toggle for every reading,
              chaptered or not; chapter status is corrected only on
              collection rows. */}
          {onReadingStateChange && (
            <ReadingStateButton title={title} isRead={isFinished} onChange={onReadingStateChange} />
          )}
          {/* Reading details (CONTEXT.md) — the ONE editor for the row's
              article tags and display details (Plan 17-02's gate holds:
              Dexie-persisted top-level rows only). Issue #245 — the reader
              bar's pencil and name ("Edit reading details"), completed by
              the EFFECTIVE title so a list never reads as identical
              buttons; the tooltip carries the visible word for sighted
              pointer users, as the mark-read button's does. */}
          {onEdit && (
            <button
              type="button"
              className="btn btn-icon library-row-edit"
              aria-label={`Edit reading details for ${title}`}
              aria-haspopup="dialog"
              title="Edit reading details"
              onClick={(event) => onEdit(event.currentTarget)}
            >
              <EditIcon />
            </button>
          )}
          <RowMoreActions
            id={id}
            title={title}
            highlightCount={highlightCount ?? 0}
            onAddToList={onAddToList}
            onMarkUnread={onMarkUnread}
            onRemove={onRemove}
          />
        </div>
      </article>
    </li>
  );
}

/**
 * Issue #245 — a row's secondary actions behind one quiet ⋯ button (the
 * shared OverflowMenu, styled as the shelf's book actions). Items are
 * listed in their reading order, the destructive Remove last; issue #246's
 * "Add to list…" sits above Remove, and issue #259's Mark unread (confirmed
 * in place — ReadingStateMenuItems) between them.
 *
 * Each item's accessible name starts with its visible words and ends with
 * the reading's title (label-in-name), so a run of rows never reads as
 * identical items. Remove runs through the menu's `choose`: the panel
 * closes and focus returns to the ⋯ button BEFORE RemoveConfirm opens, so
 * the dialog restores focus to a control that still exists.
 */
function RowMoreActions({
  id,
  title,
  highlightCount,
  onAddToList,
  onMarkUnread,
  onRemove,
}: {
  id: string;
  title: string;
  highlightCount: number;
  onAddToList?: (opener: HTMLElement) => void;
  onMarkUnread?: () => Promise<void>;
  onRemove?: () => void;
}) {
  return (
    <OverflowMenu
      label={`More actions for ${title}`}
      className="library-row-more"
      triggerClassName="library-row-more-toggle"
      menuClassName="library-row-more-list"
    >
      {({ choose }) => (
        <>
          {/* Issue #76 (decision #72) — the per-article review entry: a
              link (native middle-click / new-tab semantics) to the
              URL-scoped review while highlights exist; at zero a disabled
              item says there is nothing to review yet. */}
          <li>
            {highlightCount > 0 ? (
              <a
                className="btn overflow-menu-item library-row-highlights"
                href={`#/notebook?article=${id}`}
              >
                Review {highlightCount} {highlightCount === 1 ? "highlight" : "highlights"}{" "}
                <span className="visually-hidden">for {title}</span>
              </a>
            ) : (
              <button
                type="button"
                className="btn overflow-menu-item library-row-highlights"
                disabled
              >
                No highlights <span className="visually-hidden">for {title}</span>
              </button>
            )}
          </li>
          {onAddToList && (
            <li>
              <button
                type="button"
                className="btn overflow-menu-item library-row-add-to-list"
                aria-haspopup="dialog"
                onClick={() => choose(onAddToList)}
              >
                Add to list… <span className="visually-hidden">{title}</span>
              </button>
            </li>
          )}
          {onMarkUnread && (
            <ReadingStateMenuItems title={title} onMarkUnread={onMarkUnread} choose={choose} />
          )}
          {onRemove && (
            <li>
              <button
                type="button"
                className="btn overflow-menu-item overflow-menu-item-destructive library-row-remove"
                onClick={() => choose(onRemove)}
              >
                Remove <span className="visually-hidden">{title} from library</span>
              </button>
            </li>
          )}
        </>
      )}
    </OverflowMenu>
  );
}
