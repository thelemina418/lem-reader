// src/content/render/BlockRenderer.tsx
// Recursive semantic renderer (DOC-02 reading order, DOC-06 unsupported
// disclosure). BlockView is an exhaustive switch over the 9 locked block kinds;
// TypeScript narrowing flags any missing case at compile time (no default
// fallthrough that swallows exhaustiveness). ArticleBody renders all blocks in
// array order (DOM reading order == array order == document order, by
// construction) followed by an optional footnotes region.
//
// Security (Pitfall 6): the renderer emits ONLY React text children / JSX
// elements — code-block source renders as an auto-escaped text child of
// <pre><code>. The React raw-HTML injection prop is FORBIDDEN anywhere in this
// file; ESLint react/no-danger (enabled in Plan 01) enforces statically.
//
// DOM clobbering (Pitfall 4): footnote ids are schema-locked to /^fn-\d+$/.
// The reference anchor derives its own "fn-ref-N" id and links to the body's
// "fn-N" id — the two ids never collide, and source HTML id attributes are
// never carried through.
//
// Phase 5 Plan 05-02 (D5-15 — inline highlight rendering): ArticleBody accepts
// an optional `highlights` prop and threads per-block highlight slices through
// BlockView → InlineList via sliceRunsForHighlights (Plan 05-01). The overlay
// renders INTO the existing semantic output (NO parallel renderer — DOC-02
// reading order + D-05 offset integrity preserved). When `highlights` is
// absent or empty, ArticleBody renders exactly as before (existing tests
// regress nothing).
import type { Block, CanonicalArticle } from "../types";
import type { HighlightColor, StructureDestination } from "../schema";
import { createContext, Fragment, memo, useContext, useMemo, useState } from "react";
import { footnoteReferenceAnchorId, legacyReferenceAnchorIds } from "../footnoteReferences";
import {
  InlineList,
  SkippedSection,
  LegacyReferenceAnchorsContext,
  MeasurementProjectionContext,
  InertInteractionContext,
} from "./InlineRenderer";
import type { TextPositionSelector } from "../normalizeText";
import { articleGraphemeIndex, BLOCK_SEPARATOR, footnoteRows } from "../normalizeText";
// Issue #233 — the window shape is the Zod-inferred BlockWindow contract,
// never a hand-written parallel type (types.ts header discipline).
import type { BlockWindow } from "../../pagination/blockWindow";
import type { CodeSegment, HighlightSlice } from "../../annotations/highlightRanges";
// Spike 0007 promotion (issue #36): the ONE unified highlight slicer serves
// the scrolling walk here and the paginated walk in fragmentRenderer.tsx.
// The per-kind slice computation branches this file used to carry (paragraph/
// heading, blockquote per-child, list per-item recursion, figure caption,
// code segments) collapsed into sliceBlockHighlights + blockViewSlices.
import {
  blockGraphemeLen,
  blockViewSlices,
  sliceBlockHighlights,
} from "../../annotations/unifiedHighlightSlicer";
// Issue #42: the spoken-word marker — the render-side branch on the
// reserved id that keeps the synthetic read-aloud highlight out of the a11y
// tree, and the synthetic-entry builder the scrolling walk consumes. The
// mark anatomy itself is the shared SpokenMark (one copy for both twins).
import { spokenMarkKind, spokenMarkerEntries } from "../../annotations/spokenMarker";
import { SpokenMark } from "./SpokenMark";
// Issue #118 — the ONE shared mark-trait helpers (className + aria-label),
// used verbatim by the InlineRenderer prose twin.
import { highlightAriaLabelForText, highlightClassName } from "../../annotations/highlightColors";
// Issue #177 — the ONE has-note predicate (whitespace-only = no note).
import { hasNoteContent } from "../../annotations/noteText";
import { resolvedSkips, splitAtSkips } from "../../annotations/skips";
// Issue #196 — the active-theme tint derivation (mapping-site seam), the
// conditional snapshot spread, and the ONE --highlight-custom inline-style
// spelling for both render twins.
import { customSnapshotFields, tintMarkStyle } from "../../settings/highlightTint";
// Issue #42: the article-global spoken range type shared with the paginated
// twin (fragmentRenderer) — the same GraphemeRange the slicer clips with.
import type { GraphemeRange } from "../../annotations/unifiedHighlightSlicer";
// Phase 5 Plan 05-02: ArticleBody reads from the highlight overlay context
// when no explicit highlights prop is passed, so the scrolling ArticleBody
// renders <mark> overlays from the provider state. The measurement body
// (hidden) passes highlights={[]} to suppress. The useOptionalHighlightOverlay
// hook returns null outside a provider, so legacy callers (component tests
// without a provider) render without marks — byte-unchanged behavior.
import { useOptionalHighlightOverlay } from "../../reader/annotations/HighlightOverlay";
// Phase 20 Plan 20-04 (IMG-03/IMG-05/IMG-06 render-half): figure media
// resolution through the per-article object-URL provider. The hook is
// optional-context (null outside a provider), consumed ONLY by FigureMedia.
import { useAssetUrl } from "../assets/AssetProvider";
import { ImageIcon } from "../../ui/icons";
// Issue #233 — the windowed measurement projection slices a giant-prose
// window's boundary blocks. Issue #234 extends the projection to every
// split-semantic kind through the ONE shared primitive (the same slicing
// page fragments use — never a fork).
import { footnoteBodyBlock, resolveBlockSlice } from "../../pagination/splitBlock";
import { FootnoteReturns, footnoteMarkerLabel } from "./FootnoteReturns";
import {
  embedCardGroupName,
  embedCardLabel,
  embedCardLinkText,
  embedCardNotice,
  embedCardSliceParts,
} from "../embedCard";
import type { EmbedCard } from "../embedCard";
import { transcriptVideoIdForCard } from "../embedTranscriptAction";
import { EmbedCardActionsContext } from "./EmbedCardActionsContext";
import { UnsupportedNoticeActionsContext } from "./UnsupportedNoticeActionsContext";
import { formatIsoDate } from "../../ingestion/library/formatDate";

/**
 * The subset of a ResolvedHighlight the renderer needs. Defined locally so
 * BlockRenderer does not take a runtime dependency on the annotation state
 * layer (reader/annotations/) — the caller maps its ResolvedHighlight[] to
 * this shape. `status` drives the unresolved marker rendering (D5-04 —
 * ambiguous/orphan highlights render as a dashed-outline marker instead of
 * the normal fill).
 */
export interface ArticleBodyHighlight {
  id: string;
  /** The article-global D-05 grapheme range to render. */
  position: TextPositionSelector;
  hasNote: boolean;
  /** D5-02 tri-state — drives the unresolved marker (D5-04). */
  status: "confident" | "ambiguous" | "orphan";
  /**
   * Issue #118 — the named color choice, threaded to the render site for
   * the `color-<name>` modifier class. Optional so existing callers that
   * omit it render the Default fill (regress nothing — the `status`
   * discipline above).
   */
  color?: HighlightColor;
  /**
   * Issue #196 — the record's custom color snapshot (verbatim hex) + its
   * derived readable tint (readableHighlightTint against the ACTIVE theme,
   * computed at the mapping site so this module stays pure). When
   * `customColor` is present the mark takes the `color-custom` modifier +
   * the tint under --highlight-custom; the named `color` stays the fallback.
   */
  customColor?: string;
  tint?: string;
  /** Which stretch of a highlight with skipped sections this is (skips.ts). */
  skip?: number;
  continuation?: true;
}

/**
 * Optional data-* attributes forwarded to the rendered element. ArticleBody
 * passes `data-block-index` per top-level block (Plan 04-06) so the measurement
 * phase + pagination engine share a 1:1 block↔element mapping. Recursive
 * BlockView calls inside containers omit these props — only the top-level map
 * emits them. React does NOT auto-forward arbitrary props from a function
 * component to the underlying DOM intrinsic, so we destructure + spread.
 */
/**
 * Phase 19 Plan 19-03 (D19-13/D19-15): precomputed highlight slices for a
 * list block's items — the items-shape twin of the blockquote
 * childHighlightSlices walk. `perItem[i][j]` addresses
 * `block.items[i].content[j]`:
 *   - HighlightSlice[] for leaf paragraph/heading children (forwarded as
 *     that child BlockView's `highlightSlices`),
 *   - a nested ListItemSlices for nested bulleted/numbered-list children
 *     (D19-15 recursion — forwarded as the child's `itemHighlightSlices`),
 *   - undefined when no highlight intersects that child.
 * Self-contained recursion via props: each nested list BlockView receives
 * its OWN precomputed structure, so no global-start plumbing leaks through
 * BlockView (the helper computed everything against article-global offsets
 * up front).
 */
export interface ListItemSlices {
  /** items[i] → content[j] → child slices (dense, positional). */
  perItem: ListChildSlices[][];
}

/** One child's entry inside ListItemSlices.perItem (see the interface). */
type ListChildSlices =
  | HighlightSlice[] // leaf paragraph/heading child
  | ListItemSlices // nested list child (D19-15)
  | undefined; // no intersecting highlight / non-readable kind

type BlockViewProps = {
  block: Block;
  /** Allow paginated mode to expose one semantic block as a programmatic-only
   * page-entry anchor without adding it to ordinary Tab order. */
  tabIndex?: number;
  /**
   * Issue #235 — the hidden measurement projection renders footnote-reference
   * anchors WITHOUT their fn-ref-N ids (the visible page is the only place an
   * exposed identifier may exist — no duplicate exposed footnote ids in the
   * hidden measurement tree). The marker text still renders: it is the
   * block's canonical stream.
   */
  measurementProjection?: boolean;
  /**
   * Phase 5 Plan 05-02: per-block highlight slices (from sliceRunsForHighlights).
   * When present, InlineList wraps highlighted slices in <mark>. Absent for
   * non-paragraph/heading kinds + the measurement body.
   */
  highlightSlices?: HighlightSlice[];
  /**
   * Phase 5 Plan 05-07: per-child highlight slices for a blockquote block,
   * indexed by child position in block.children. Consumed ONLY by the
   * blockquote case to forward childHighlightSlices[i] as each child
   * BlockView's `highlightSlices` — so a child paragraph renders its <mark>.
   * An element may be undefined when that child has no intersecting highlight
   * or is a non-paragraph/heading kind. Absent for non-container kinds + the
   * measurement body.
   */
  childHighlightSlices?: (HighlightSlice[] | undefined)[];
  /**
   * Phase 19 Plan 19-03 (D19-13/D19-15): per-item highlight slices for a
   * bulleted/numbered-list block (from computeListItemSlices). Consumed ONLY
   * by the list cases to thread each item's content children — leaf children
   * get highlightSlices, nested-list children get their own itemHighlightSlices.
   * Absent for non-list kinds + the measurement body.
   */
  itemHighlightSlices?: ListItemSlices;
  /**
   * Phase 19 Plan 19-03 (D19-01): highlight slices for a figure's CAPTION
   * runs (computed against the Pitfall 1 symmetric captionGlobalStart —
   * see ArticleBody's figure branch). Consumed ONLY by the figure case to
   * feed the figcaption InlineList. The <img>/alt surface renders no marks
   * ever (alt is an attribute — the interior-gap visual is plain surface
   * per D19-02/UI-SPEC). Absent for non-figure kinds + the measurement body.
   */
  captionHighlightSlices?: HighlightSlice[];
  /**
   * Phase 19 Plan 19-03 (D19-01): verbatim-source segments for a code block
   * (from sliceCodeForHighlights). Consumed ONLY by the code-block case:
   * plain segments render as React text children, highlighted segments wrap
   * in <mark class="highlight"> with the InlineRenderer mark discipline.
   * Absent for non-code kinds + the measurement body → byte-unchanged
   * `<code>{block.source}</code>`.
   */
  codeSegments?: CodeSegment[];
} & {
  [K in `data-${string}`]?: string | number | undefined;
};

/**
 * Spec #68 / issue #71 — the Correction view frames blocks INSIDE a
 * quotation too (each is correctable on its own). ArticleBody's `childFrame`
 * rides this context to the blockquote case, with the path of the block
 * being rendered; absent everywhere else, so reading renders byte-unchanged.
 */
type ChildFrame = (path: readonly number[], element: React.ReactElement) => React.ReactNode;
const ChildFrameContext = createContext<ChildFrame | null>(null);
const EMPTY_PATH: readonly number[] = [];
const BlockPathContext = createContext<readonly number[]>(EMPTY_PATH);

export function BlockView({
  block,
  highlightSlices,
  childHighlightSlices,
  itemHighlightSlices,
  captionHighlightSlices,
  codeSegments,
  tabIndex,
  measurementProjection,
  ...rest
}: BlockViewProps) {
  const elementProps = { ...rest, tabIndex };
  const legacyAnchorIds = useContext(LegacyReferenceAnchorsContext);
  const inert = useContext(InertInteractionContext);
  const childFrame = useContext(ChildFrameContext);
  const parentPath = useContext(BlockPathContext);
  switch (block.kind) {
    case "heading": {
      const Tag = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Tag {...elementProps}>
          <InlineList runs={block.content} highlightSlices={highlightSlices} />
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p {...elementProps}>
          <InlineList runs={block.content} highlightSlices={highlightSlices} />
        </p>
      );
    case "blockquote":
      return (
        <blockquote {...elementProps}>
          {block.children.map((child, i) => {
            // Plan 05-07: forward the per-child slice (computed by ArticleBody
            // walking block.children) so each child paragraph reaches InlineList
            // with its own slices and renders the <mark>. Optional chaining
            // keeps absent/undefined as "no slices" (byte-unchanged when no
            // highlight intersects this child).
            const childEl = (
              <BlockView
                key={i}
                block={child}
                highlightSlices={childHighlightSlices?.[i]}
                measurementProjection={measurementProjection}
              />
            );
            if (childFrame === null) return childEl;
            const path = [...parentPath, i];
            return (
              <BlockPathContext.Provider key={i} value={path}>
                {childFrame(path, childEl)}
              </BlockPathContext.Provider>
            );
          })}
        </blockquote>
      );
    case "bulleted-list":
      return (
        <ul {...elementProps}>
          {block.items.map((item, i) => (
            <li key={i}>
              {item.content.map((c, j) => (
                // Plan 19-03 (D19-13/D19-15): forward the per-child slice
                // computed by computeListItemSlices — leaf paragraph/heading
                // children consume highlightSlices; nested list children
                // consume itemHighlightSlices (self-contained recursion via
                // props). Optional lookups keep absent/undefined as "no
                // slices" (byte-unchanged when no highlight intersects).
                <BlockView
                  key={j}
                  block={c}
                  measurementProjection={measurementProjection}
                  highlightSlices={leafSlicesFor(itemHighlightSlices, i, j)}
                  itemHighlightSlices={nestedSlicesFor(itemHighlightSlices, i, j)}
                />
              ))}
            </li>
          ))}
        </ul>
      );
    case "numbered-list":
      return (
        <ol {...elementProps} start={block.start}>
          {block.items.map((item, i) => (
            <li key={i}>
              {item.content.map((c, j) => (
                <BlockView
                  key={j}
                  block={c}
                  measurementProjection={measurementProjection}
                  highlightSlices={leafSlicesFor(itemHighlightSlices, i, j)}
                  itemHighlightSlices={nestedSlicesFor(itemHighlightSlices, i, j)}
                />
              ))}
            </li>
          ))}
        </ol>
      );
    case "figure":
      return (
        <figure {...elementProps}>
          <FigureMedia block={block} />
          {block.caption.length > 0 && (
            <figcaption>
              {/* Plan 19-03 (D19-01): caption marks — the figcaption
                  InlineList consumes slices computed against the Pitfall 1
                  symmetric offset (ArticleBody's figure branch). Mark
                  anatomy identical to prose. The img/alt surface renders no
                  marks ever (alt is an attribute — D19-02 gap by
                  construction). */}
              <InlineList runs={block.caption} highlightSlices={captionHighlightSlices} />
            </figcaption>
          )}
        </figure>
      );
    case "code-block": {
      // NEVER inject raw HTML (Pitfall 6); React escapes source text.
      // Plan 19-03 (D19-01): when codeSegments are present (verbatim-source
      // segmentation via sliceCodeForHighlights), highlighted segments wrap
      // in <mark class="highlight"> carrying the SAME discipline as
      // InlineRenderer's marks — data-highlight-id, tabIndex,
      // per-segment aria-label, hasNote/unresolved modifiers, and the DOM id
      // only on the highlight's first segment (Pitfall 2). Segments
      // concatenate to EXACTLY the source (whitespace/newlines preserved);
      // plain segments render as bare text children via keyed Fragments (no
      // wrapper DOM node — pre/code geometry byte-stable, UI-SPEC
      // Interaction 7).
      if (!codeSegments) {
        return (
          <pre {...elementProps}>
            <code>{block.source}</code>
          </pre>
        );
      }
      return (
        <pre {...elementProps}>
          <code>
            {codeSegments.map((seg, i) => {
              if (seg.entry === null) {
                return <Fragment key={i}>{seg.text}</Fragment>;
              }
              // Issue #42 — the synthetic spoken-word marker inside code:
              // the SAME aria-hidden, non-focusable anatomy as the prose
              // path (the shared SpokenMark) — never in the accessibility
              // tree, never a popover target.
              const spokenKind = spokenMarkKind(seg.entry.id);
              if (spokenKind !== null) {
                return (
                  <SpokenMark key={i} kind={spokenKind}>
                    {seg.text}
                  </SpokenMark>
                );
              }
              if (seg.entry.skip !== undefined) {
                return (
                  <SkippedSection key={i} highlightId={seg.entry.id} index={seg.entry.skip}>
                    {seg.text}
                  </SkippedSection>
                );
              }
              const status = seg.entry.status ?? "confident";
              // Issue #118 — the named-color modifier + the announced label
              // ride the ONE shared traits helpers (the InlineRenderer prose
              // twin); unresolved derives from the status inside them.
              // Issue #196 — a custom snapshot swaps in the color-custom
              // modifier + the derived tint's inline style (same helpers,
              // same anatomy — never a forked code twin).
              const traits = {
                color: seg.entry.color ?? "default",
                customColor: seg.entry.customColor,
                hasNote: seg.entry.hasNote,
                status,
              };
              return (
                <mark
                  key={i}
                  id={seg.isFirst === true ? `hl-${seg.entry.id}` : undefined}
                  className={highlightClassName(traits)}
                  data-highlight-id={seg.entry.id}
                  tabIndex={inert ? undefined : 0}
                  aria-label={highlightAriaLabelForText(seg.text, traits)}
                  style={tintMarkStyle(seg.entry.tint)}
                >
                  {seg.text}
                </mark>
              );
            })}
          </code>
        </pre>
      );
    }
    case "footnote-reference": {
      // footnoteId matches /^fn-\d+$/ (Plan 01 Task 2). Extract N and derive
      // distinct ids: anchor gets "fn-ref-N", body <li> keeps "fn-N"
      // (Pitfall 4 fix — DO NOT set the anchor id to block.footnoteId).
      // Issue #235: the measurement projection omits BOTH the id and the
      // href — the hidden tree carries no exposed footnote identifiers.
      // Review H1 — the id is this occurrence's (legacy rows are numbered
      // in document order), so a second citation never duplicates fn-ref-N.
      const anchorId =
        legacyAnchorIds?.get(block) ?? footnoteReferenceAnchorId(block.footnoteId, 1);
      // Issue #235: the measurement projection omits BOTH the id and the
      // href — the hidden tree carries no exposed footnote identifiers and
      // renders the marker as plain inline text (the tree is inert; a link
      // without a target would be dead chrome).
      if (measurementProjection) {
        return (
          <sup {...elementProps}>
            <span>{block.marker}</span>
          </sup>
        );
      }
      if (inert) {
        return (
          <sup {...elementProps}>
            <span className="inert-link">{block.marker}</span>
          </sup>
        );
      }
      return (
        <sup {...elementProps}>
          <a
            id={anchorId}
            href={`#${block.footnoteId}`}
            aria-label={footnoteMarkerLabel(block.marker)}
          >
            {block.marker}
          </a>
        </sup>
      );
    }
    case "unsupported":
      // DOC-06: inline <details> at canonical position (UI-SPEC §Interaction 3).
      // Native <details> is keyboard-accessible + screen-reader-compatible by
      // default. Summary microcopy is verbatim from UI-SPEC §Copywriting.
      // The block root is the notice card (data-unsupported-notice, the
      // measurer's "unsupported" kind) so "Hide" (#124) can sit beside the
      // collapsed summary — outside <summary>, where controls don't belong.
      return (
        <div {...elementProps} className="disclosure" data-unsupported-notice="">
          <details className="disclosure-details">
            <summary>Some content from the original article isn't supported yet.</summary>
            <ul>
              <li>{block.plainDescription}</li>
            </ul>
          </details>
          <HideNoticeAction block={block} inert={inert} />
        </div>
      );
    case "embed-card":
      return (
        <EmbedCardView
          card={block}
          inert={inert}
          elementProps={elementProps}
          paragraphSlices={childHighlightSlices}
        />
      );
  }
}

/**
 * Issue #124 — "Hide": hides this one unsupported block from reading (a hide
 * correction; it comes back from the Correction view). Beside the summary,
 * so the reader can hide a notice without expanding it. Absent outside
 * reading (no provider), in the Correction view (inert — X hides blocks
 * there), and when the hide isn't available.
 */
function HideNoticeAction({ block, inert }: { block: Block; inert: boolean }) {
  const actions = useContext(UnsupportedNoticeActionsContext);
  if (inert || !actions || !actions.canHide(block)) return null;
  return (
    <button
      type="button"
      className="btn btn-quiet disclosure-hide"
      aria-label="Hide this notice"
      onClick={() => actions.hide(block)}
    >
      Hide
    </button>
  );
}

/**
 * Spec #81 / ADR 0015 — the embed card: a calm, static labelled group in the
 * article's flow. Nothing from the other service is loaded: no frame, player,
 * script or remote image — the only URL in the card is the open-original
 * link, which opens a new tab with no opener and no referrer and says so.
 * Rendered as a <div role="group"> (never figure/blockquote) so a third
 * party's content can't be mistaken for the author's own; the measurement
 * DOM recognizes it by `data-embed-card`.
 *
 * Reading text (title, post paragraphs) renders as real paragraphs; the
 * provider label, author line, notices and link are chrome, outside the
 * text stream. A not-captured card's notice leads the card (it names what
 * the card is), so a screen reader hears the limit inside the group.
 */
function EmbedCardView({
  card,
  inert,
  elementProps,
  paragraphSlices,
}: {
  card: Extract<Block, { kind: "embed-card" }>;
  inert: boolean;
  elementProps: React.HTMLAttributes<HTMLElement> & { tabIndex?: number };
  /** Issue #84 — highlight slices per reading paragraph (title first, then
   * each post text paragraph), from the unified slicer's "children" arm. */
  paragraphSlices?: (HighlightSlice[] | undefined)[];
}) {
  const label = embedCardLabel(card);
  const notice = embedCardNotice(card);
  const linkText = embedCardLinkText(card);
  // A paginated slice of a long post carries only its share of the chrome:
  // the header with the first part, the media note and link with the last.
  const parts = embedCardSliceParts(card);
  const titleOffset = card.title !== undefined ? 1 : 0;
  const hasReadingText = card.title !== undefined || card.text !== undefined;
  return (
    <div
      {...(elementProps as React.HTMLAttributes<HTMLDivElement>)}
      className="embed-card"
      role="group"
      aria-label={embedCardGroupName(card)}
      data-embed-card={card.embedKind}
    >
      {parts.head ? (
        notice === undefined ? (
          <p className="embed-card-label">{label}</p>
        ) : (
          <p className="embed-card-label embed-card-notice">{notice}</p>
        )
      ) : null}
      {parts.head ? <EmbedCardThumbnail card={card} /> : null}
      {parts.head && (card.author !== undefined || card.publishedAt !== undefined) ? (
        <p className="embed-card-author">
          {card.author?.name}
          {card.author?.handle !== undefined ? ` ${card.author.handle}` : null}
          {/* Issue #87 — when the post was published, if known. */}
          {card.publishedAt !== undefined ? (
            <>
              {card.author !== undefined ? " · " : null}
              <time dateTime={card.publishedAt}>{formatIsoDate(card.publishedAt)}</time>
            </>
          ) : null}
        </p>
      ) : null}
      {/* Issue #84 — the card's READING TEXT (exactly its text-stream
          contribution: title, then post paragraphs) in one wrapper, so
          selection capture and pagination line boxes address it without
          the chrome around it. */}
      {hasReadingText ? (
        <div className="embed-card-body" data-embed-card-text="">
          {card.title !== undefined ? (
            <p className="embed-card-title">
              <InlineList runs={card.title} highlightSlices={paragraphSlices?.[0]} />
            </p>
          ) : null}
          {card.text?.map((runs, i) => (
            <p key={i} className="embed-card-text">
              <InlineList runs={runs} highlightSlices={paragraphSlices?.[i + titleOffset]} />
            </p>
          ))}
        </div>
      ) : null}
      {parts.tail && card.mediaNotShown === true ? (
        <p className="embed-card-media-note">Post includes media — open the original.</p>
      ) : null}
      {parts.tail ? (
        <p className="embed-card-open">
          {inert ? (
            <span className="inert-link">{linkText}</span>
          ) : (
            <a
              href={card.url}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              {linkText} <span className="visually-hidden">(opens in a new tab)</span>
            </a>
          )}
        </p>
      ) : null}
      {parts.tail ? <EmbedCardTranscriptAction card={card} inert={inert} /> : null}
    </div>
  );
}

/**
 * Issue #86 — a captured card's still thumbnail, stored with the article
 * like a figure's image. Only the resolved local object URL ever reaches the
 * img (never the remote originalSrc), and the box takes its size from the
 * stored dimensions whether or not the image has resolved, so pagination
 * never shifts when it loads. No play overlay; alt comes from the model ("",
 * decorative, when the card's title already says what it is). A thumbnail
 * that won't decode leaves the empty box (same geometry), never a remote
 * retry. A card with no stored thumbnail renders nothing here.
 */
/**
 * Issue #205 — a hidden measurement projection loads its images eagerly: a
 * lazy image in a visibility:hidden box far below the fold may never start
 * loading, so the chapter could not decode its images before its first
 * measurement pass. Visible reading surfaces stay lazy.
 */
function useImageLoading(): "eager" | "lazy" {
  return useContext(MeasurementProjectionContext) ? "eager" : "lazy";
}

function EmbedCardThumbnail({ card }: { card: EmbedCard }) {
  const thumbnail = card.thumbnail;
  const objectUrl = useAssetUrl(thumbnail?.src);
  const [broken, setBroken] = useState(false);
  const loading = useImageLoading();
  if (thumbnail?.src === undefined) return null;
  const { width, height } = thumbnail;
  const hasDims = width !== undefined && height !== undefined;
  return (
    <div
      className="embed-card-thumbnail"
      style={{
        aspectRatio: hasDims ? `${width} / ${height}` : "var(--figure-placeholder-ratio)",
        ...(width !== undefined ? { width: `${width}px` } : {}),
      }}
    >
      {objectUrl !== undefined && !broken ? (
        <img
          src={objectUrl}
          alt={thumbnail.alt}
          width={width}
          height={height}
          loading={loading}
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : null}
    </div>
  );
}

/**
 * Issue #88 — "Add transcript to library" on a YouTube card (the transcript-
 * as-article path, #39). Rendered for every YouTube card whatever the
 * context, so the hidden measurement body lays the card out exactly as the
 * visible page does; inert (the Correction view) it is plain text with no
 * tab stop. Outcomes go to the reader's status region, never the card.
 */
function EmbedCardTranscriptAction({ card, inert }: { card: EmbedCard; inert: boolean }) {
  const actions = useContext(EmbedCardActionsContext);
  if (transcriptVideoIdForCard(card) === null) return null;
  return (
    <p className="embed-card-actions">
      {inert ? (
        <span className="inert-link">Add transcript to library</span>
      ) : (
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => actions?.addTranscript(card)}
        >
          Add transcript to library
        </button>
      )}
    </p>
  );
}

/**
 * FigureMedia — Phase 20 Plan 20-04 (D20-13/D20-14, UI-SPEC §Component
 * Inventory): the ONE media surface for the figure block's four states.
 * A dedicated component because the broken-state swap needs local state
 * (onError → placeholder INSIDE the same reserved box) and the resolution
 * hook — both would violate rules-of-hooks inside BlockView's per-kind
 * switch (the same reason ArticleBody calls its context hook at the top).
 *
 * States → surfaces (exactly two):
 *   - accepted + resolvable → `<img>` on the resolved-object-URL branch
 *     ONLY: width/height attributes + inline aspect-ratio from the STORED
 *     dims (the model is the geometry authority — decode is paint, never
 *     layout, D20-13/IMG-06), loading="lazy" decoding="async" (UI-SPEC
 *     Interaction 8), onError → the broken swap below.
 *   - refused (no src) / legacy (remote httpUrl src — NEVER fetched,
 *     IMG-03 by construction: the img element is emitted only on this
 *     resolved branch) / broken (onError, or an unresolved/missing row) →
 *     the `.figure-placeholder` span: framed box + 20px image glyph
 *     (aria-hidden, header-icon stroke anatomy) + the VISIBLE alt text,
 *     or the verbatim "Image unavailable." note when alt is empty (never
 *     both — the note never replaces non-empty alt; alt is the
 *     recoverable content, D20-06). One identical surface for every
 *     non-asset state (D20-14) — geometry from the model never changes
 *     (Pitfall 5): stored dims when present, the
 *     --figure-placeholder-ratio default when absent.
 *
 * The figcaption branch in the figure case above is byte-identical in
 * every state (D19-01); this component renders ONLY the media box. The
 * placeholder's visible alt text is media-box text — unmarkable (D19-02
 * gap rule extends to visible alt, UI-SPEC Auto-Resolved #13).
 */
/**
 * A Footnote body's visible content (issue #59) — the ONE renderer every
 * footnote surface shares (scrolling notes section, windowed measurement
 * rows, paged entries), so the hidden measurement rows and the visible page
 * always lay out the same paragraphs. `body` is the note's block-shaped view
 * (footnoteBodyBlock), optionally sliced through resolveBlockSlice:
 *
 * - a one-paragraph note renders its runs inline (byte-identical to the
 *   pre-#59 markup), in `<span data-footnote-content>` when `contentWrapper`;
 * - a multi-paragraph note renders one `<p>` per paragraph (never a
 *   blockquote — the container is a coordinate view only) inside
 *   `.footnote-paragraphs`. Its last paragraph runs inline (app.css), so the
 *   return the caller places after this element trails the note's text.
 *
 * `contentWrapper` marks the element the overflow guard reads: its
 * textContent is exactly the note's raw run text, chrome-free.
 */
export function FootnoteBodyContent({
  body,
  highlightSlices,
  childHighlightSlices,
  contentWrapper = false,
}: {
  body: Block;
  highlightSlices?: HighlightSlice[];
  childHighlightSlices?: (HighlightSlice[] | undefined)[];
  contentWrapper?: boolean;
}): React.ReactElement {
  const wrapperProps = contentWrapper ? { "data-footnote-content": "" } : {};
  if (body.kind !== "blockquote") {
    const runs = body.kind === "paragraph" ? body.content : [];
    const inline = <InlineList runs={runs} highlightSlices={highlightSlices} />;
    return contentWrapper ? <span {...wrapperProps}>{inline}</span> : inline;
  }
  return (
    <div className="footnote-paragraphs" {...wrapperProps}>
      {body.children.map((child, i) => (
        <p key={i}>
          <InlineList
            runs={child.kind === "paragraph" ? child.content : []}
            highlightSlices={childHighlightSlices?.[i]}
          />
        </p>
      ))}
    </div>
  );
}

function FigureMedia({ block }: { block: Extract<Block, { kind: "figure" }> }) {
  const objectUrl = useAssetUrl(block.src);
  const [broken, setBroken] = useState(false);
  const loading = useImageLoading();
  const hasDims = block.width !== undefined && block.height !== undefined;
  const aspectRatio = hasDims
    ? `${block.width} / ${block.height}`
    : "var(--figure-placeholder-ratio)";

  if (objectUrl !== undefined && !broken) {
    return (
      <img
        src={objectUrl}
        alt={block.alt}
        width={block.width}
        height={block.height}
        loading={loading}
        decoding="async"
        style={{ aspectRatio }}
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="figure-placeholder" style={{ aspectRatio }}>
      {/* The shared image glyph (ui/icons) — aria-hidden decorative. Color
          inherits the span's --ink-soft via currentColor. */}
      <ImageIcon />
      <span>{block.alt.length > 0 ? block.alt : "Image unavailable."}</span>
    </span>
  );
}

/**
 * Cumulative article-global D-05 grapheme start offset + length for every
 * block, built in ONE linear pass over the article (260820 giant-article
 * freeze: the former per-block computeBlockGlobalStart re-segmented all
 * preceding blocks on EVERY render — O(n²) ≈ 158k Intl.Segmenter
 * segmentations (~48M graphemes) per render of a 562-block article, which
 * CPU profiling attributed 94% of a 192s scroll-burst sample to
 * BlockRenderer.tsx alone). The numbers are byte-identical to the former
 * walk: the same blockNormalizedText + graphemeClusters lengths +
 * BLOCK_SEPARATOR joins, accumulated once instead of re-derived per block.
 *
 * Returns null when no highlights intersect the article — the start/length
 * index is consumed ONLY by highlight slice filtering, so the no-highlight
 * render path (the common case, incl. the hidden measurement body) does
 * zero grapheme segmentation work at all. Index construction stays with the
 * CALLER (spike 0007 risk mitigation): the unified slicer takes `origin` as
 * input and never re-accumulates per block.
 */
interface BlockHighlightIndex {
  /** Article-global D-05 grapheme start of article.blocks[i]. */
  starts: number[];
  /** D-05 grapheme length of article.blocks[i]. */
  lens: number[];
}

function buildBlockHighlightIndex(article: CanonicalArticle): BlockHighlightIndex | null {
  const starts = new Array<number>(article.blocks.length);
  const lens = new Array<number>(article.blocks.length);
  let acc = 0;
  for (let i = 0; i < article.blocks.length; i++) {
    starts[i] = acc;
    const len = blockGraphemeLen(article.blocks[i]!, article.lang);
    lens[i] = len;
    acc += len + BLOCK_SEPARATOR.length;
  }
  return { starts, lens };
}

/** Leaf-slice lookup for the list cases: perItem[i][j] when it is a run-slice array. */
function leafSlicesFor(
  slices: ListItemSlices | undefined,
  i: number,
  j: number,
): HighlightSlice[] | undefined {
  const child = slices?.perItem[i]?.[j];
  return Array.isArray(child) ? child : undefined;
}

/** Nested-list lookup for the list cases: perItem[i][j] when it is a ListItemSlices. */
function nestedSlicesFor(
  slices: ListItemSlices | undefined,
  i: number,
  j: number,
): ListItemSlices | undefined {
  const child = slices?.perItem[i]?.[j];
  return child != null && !Array.isArray(child) ? child : undefined;
}

/**
 * ArticleBody — memoized on (article identity, explicit highlights identity)
 * so sibling state changes in the owner (ArticleView's per-scroll-event
 * progress ratio, the per-turn pageState mirror) do NOT re-render the whole
 * block tree. Context (HighlightOverlay) updates still propagate — memo only
 * gates PROP-driven re-renders, and useContext subscribes independently —
 * so live highlight changes keep re-rendering the scrolling body (260820
 * giant-article freeze: each owner re-render previously re-ran the whole
 * render at quadratic cost; callers that pass `highlights` must pass a
 * referentially stable value — see EMPTY_HIGHLIGHTS in ArticleView).
 */
export const ArticleBody = memo(
  function ArticleBody({
    article,
    highlights: explicitHighlights,
    spokenRange,
    spokenSentenceRange,
    blockWindow,
    measurementProjection = false,
    contentRange,
    boundarySlot,
    inertInteractions = false,
    blockFrame,
    childFrame,
    highlightOffsetMap,
  }: {
    article: CanonicalArticle;
    /**
     * Ephemeral measurement window (the Zod-inferred BlockWindow contract);
     * indices always refer to the original article. Issue #233: a giant-prose
     * continuation window additionally carries intra-block slice bounds — its
     * HEAD block renders from startGrapheme and its single-block TAIL ends at
     * endGrapheme, via the shared paragraph projection primitive. The window
     * sequence still covers every source grapheme exactly once in original
     * coordinates. Issue #235: a window may instead carry FOOTNOTE fields —
     * a homogeneous footnote window renders the scope's canonical rows as
     * id-less, chrome-free <li data-footnote-index> measurement rows (the
     * visible page renders the identified anatomy through PageFragmentView).
     */
    blockWindow?: BlockWindow;
    /**
     * Issue #235 — TRUE for every hidden measurement body (the windowed
     * projection AND the legacy full-body clone): footnote-reference anchors
     * render without fn-ref-N ids and the footnotes section without fn-N ids,
     * so the hidden tree never duplicates an exposed footnote identifier.
     * Visible trees never set this.
     */
    measurementProjection?: boolean;
    /**
     * Optional: resolved highlights to render as <mark> overlays. When absent,
     * ArticleBody reads from the HighlightOverlay context (so the scrolling
     * ArticleBody renders marks from the provider). When explicitly `[]` (the
     * measurement body), marks are suppressed. The caller maps its
     * ResolvedHighlight[] to ArticleBodyHighlight[] — this module does not take
     * a runtime dep on the annotation state layer's ResolvedHighlight type.
     */
    highlights?: readonly ArticleBodyHighlight[];
    /**
     * Issue #42: the article-global D-05 grapheme range speech is currently
     * inside, rendered through the unified slicer as the synthetic
     * aria-hidden spoken-word marker (SPOKEN_MARKER_ID). Null/absent → no
     * marker (byte-unchanged rendering). NEVER pass a live range to the
     * hidden measurement body — measurement must stay marker-free so the
     * page geometry stays the typography-only truth. The prop changes
     * identity per spoken word; the memo comparator threads it so the
     * per-word re-render stays scoped to the marker channel.
     */
    spokenRange?: GraphemeRange | null;
    /**
     * Issue #197: the spoken sentence's range, drawn beneath the spoken word
     * (mark.spoken-sentence, cut around the word and the annotations). Same
     * contract as spokenRange: null/absent → no band; never on the hidden
     * measurement body.
     */
    spokenSentenceRange?: GraphemeRange | null;
    /**
     * Issue #244 — a node rendered in-flow directly AFTER the block with
     * this data-block-index (scrolling whole-article bodies only — the
     * paginated path renders page fragments, never this body; measurement
     * bodies never pass it). The chapter assignment's continue-the-work
     * affordance rides this slot: it sits at the assigned chapter's true
     * end, in flow, with zero effect on canonical coordinates, pagination,
     * or measurement. The node must be referentially stable across the
     * owner's renders (the comparator threads BOTH fields) so the slot
     * never defeats the body memo — the ArticleView owner memoizes it.
     */
    boundarySlot?: { afterBlockIndex: number; node: React.ReactNode };
    /** Scrolling assignment bounds over the original article. Unlike a
     * measurement window, this is visible content with canonical overlays;
     * only the final destination includes the work's footnotes. */
    contentRange?: StructureDestination;
    /**
     * Spec #68 / issue #70 — the Correction view's body: links, footnote
     * references and highlight marks render inert (InertInteractionContext),
     * and the footnotes section carries no ids or focus targets. Reading
     * surfaces never set it.
     */
    inertInteractions?: boolean;
    /**
     * Spec #68 / issue #70 — wraps each top-level block element (the one
     * carrying data-block-index) in the caller's chrome: the Correction
     * view's boundary + type label. Absent → byte-unchanged rendering. Must
     * be referentially stable across renders (the memo comparator threads
     * it).
     */
    blockFrame?: (index: number, element: React.ReactElement) => React.ReactNode;
    /**
     * Spec #68 / issue #71 — the Correction view's frame for a block inside
     * a quotation, given its path ([top-level index, child index, …]).
     * Must be referentially stable.
     */
    childFrame?: ChildFrame;
    /**
     * Spec #68 / issue #71 — maps context highlight offsets (reading
     * coordinates) into this body's article (the Correction view renders
     * hidden blocks the reading coordinates skip). Absent → identity.
     */
    highlightOffsetMap?: (offset: number) => number;
  }): React.ReactElement {
    // Call the context hook UNCONDITIONALLY (rules-of-hooks) — even when
    // explicitHighlights is provided. The return value is only used when the
    // prop is absent. This is the safe pattern: always call hooks at the top.
    const ctx = useOptionalHighlightOverlay();

    // Effective highlights: the explicit prop, OR context-derived, OR empty.
    // Plan 05-04 (D5-04 / ANNO-07): ambiguous + orphan highlights ALSO render
    // inline — at their best-effort vicinity (resolvedPosition = first candidate
    // for ambiguous, stored position hint for orphan). The status field threads
    // through sliceRunsForHighlights → HighlightSlice → InlineRenderer so the
    // renderer emits mark.highlight.unresolved (dashed outline) instead of the
    // normal fill (Pitfall 7 — never silent re-attach). Filtering to confident-
    // only here would HIDE ambiguous/orphan highlights entirely, which violates
    // ANNO-07's "explicit state instead of silent reattachment" contract.
    let effectiveHighlights: ArticleBodyHighlight[];
    if (explicitHighlights !== undefined) {
      effectiveHighlights = [...explicitHighlights];
    } else {
      const resolved = ctx?.highlights ?? [];
      // Issue #196 — the readable tint derives HERE (the mapping site) so
      // the render twins stay pure: the active theme's base pair rides the
      // overlay context (the provider's host feeds it from settings), and
      // the ONE derivation (readableHighlightTint) runs per custom-color
      // record. Provider-less callers render the named fallback (tint
      // undefined → no inline style, the CSS default fill).
      const bases = ctx?.bases;
      effectiveHighlights = resolved
        .filter((h) => h.resolvedPosition !== null)
        .flatMap((h) =>
          splitAtSkips(ctx!.article, { h, position: h.resolvedPosition! }, resolvedSkips(h)),
        )
        .map(({ h, position, ...piece }) => ({
          ...piece,
          id: h.record.id,
          position: highlightOffsetMap
            ? {
                start: highlightOffsetMap(position.start),
                end: highlightOffsetMap(position.end),
              }
            : position,
          // Issue #177 — the has-note modifier rides the ONE shared
          // predicate: a persisted whitespace-only row (pre-#177 data)
          // renders as the no-note shape, consistent with every other gate.
          hasNote: hasNoteContent(h.note?.text ?? ""),
          status: h.status,
          // Issue #118 — the hydrated record's color is typed non-optional
          // (the schema's `.default("default")` parse output), so the
          // context-mapped highlight carries the field directly.
          color: h.record.color,
          // Issue #196 — the custom snapshot + its derived tint ride
          // together (the ONE conditional spelling; tint undefined without
          // bases — the fallback fill).
          ...customSnapshotFields(h.record.customColor, bases),
        }));
    }
    // Issue #42: the synthetic spoken-word entry joins the SAME slicing
    // input — the slicer clips it per block like any highlight; the
    // renderers branch on the reserved id for the aria-hidden anatomy.
    // Issue #197 — the spoken sentence joins too, cut around the word and
    // the annotations (the slicer draws disjoint ranges only).
    if (spokenRange != null || spokenSentenceRange != null) {
      effectiveHighlights.push(
        ...spokenMarkerEntries(
          { word: spokenRange ?? null, sentence: spokenSentenceRange ?? null },
          effectiveHighlights,
        ),
      );
    }

    // 260820: the linear cumulative block-start index (see
    // buildBlockHighlightIndex). Gated on highlights — with zero highlights
    // (the common render, incl. the hidden measurement body) the index is
    // null and the per-block map below does NO grapheme segmentation.
    const highlightIndex = useMemo(
      () => (effectiveHighlights.length > 0 ? buildBlockHighlightIndex(article) : null),
      // effectiveHighlights is a fresh array per render by construction (the
      // spread/map above); when non-empty the memo re-runs per render and the
      // rebuild is the one linear pass this fix exists for. When empty the
      // guard short-circuits before any segmentation work.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [article, effectiveHighlights.length > 0],
    );

    const bodyBounds = blockWindow ?? contentRange;
    const contentIndex = contentRange ? articleGraphemeIndex(article) : null;
    return (
      <MeasurementProjectionContext.Provider value={measurementProjection}>
        <InertInteractionContext.Provider value={inertInteractions}>
          <LegacyReferenceAnchorsContext.Provider value={legacyReferenceAnchorIds(article)}>
            <ChildFrameContext.Provider value={childFrame ?? null}>
              {article.blocks
                .slice(bodyBounds?.startBlock ?? 0, bodyBounds?.endBlock)
                .map((block, localIndex) => {
                  const i = localIndex + (bodyBounds?.startBlock ?? 0);
                  // Issues #233/#234 — project the window's boundary blocks: the
                  // head block renders from startGrapheme (a continuation tail
                  // slice); the last block ends at endGrapheme when the window
                  // stops mid-block (an interior continuation). Any split-semantic
                  // kind carries the projection through the ONE shared primitive
                  // (resolveBlockSlice — paragraphs, lists, blockquotes); atomic
                  // kinds and whole ranges return the source block unchanged.
                  // Giant atomic kinds never enter windows — canUseBlockWindows
                  // refuses them.
                  let rendered = block;
                  let sliced = false;
                  const startCut =
                    i === bodyBounds?.startBlock ? (bodyBounds.startGrapheme ?? 0) : 0;
                  if (bodyBounds) {
                    const isTail = i === bodyBounds.endBlock - 1;
                    const endCut = isTail ? (bodyBounds.endGrapheme ?? undefined) : undefined;
                    if (startCut > 0 || endCut !== undefined) {
                      rendered = resolveBlockSlice(
                        block,
                        startCut,
                        endCut ?? Number.POSITIVE_INFINITY,
                        article.lang,
                      );
                      sliced = rendered !== block;
                    }
                  }
                  // 260820: O(1) start lookup from the linear index (null when no
                  // highlights — the value is consumed only by highlight filtering).
                  const blockGlobalStart = highlightIndex?.starts[i] ?? 0;
                  // Measurement slices carry no overlays. Visible scrolling
                  // slices use the projected text with its ORIGINAL source origin,
                  // so highlights and spoken markers retain canonical coordinates.
                  const slices =
                    sliced && contentRange === undefined
                      ? {}
                      : blockViewSlices(
                          highlightIndex === null
                            ? null
                            : sliceBlockHighlights({
                                block: rendered,
                                origin: blockGlobalStart + startCut,
                                visibleLen: sliced
                                  ? blockGraphemeLen(rendered, article.lang)
                                  : (highlightIndex.lens[i] ?? 0),
                                highlights: effectiveHighlights,
                                lang: article.lang,
                              }),
                        );
                  // data-block-index establishes the 1:1 top-level block↔element mapping
                  // the measurement phase + pagination engine share (Plan 04-06). It is
                  // emitted ONLY here at the top-level ArticleBody map — recursive
                  // <BlockView> calls inside the blockquote/list renderers do NOT carry
                  // it (container interiors are not article.blocks entries). The
                  // attribute is presentation-only (a numeric array index); React
                  // serializes the number to a string attribute value.
                  const blockEl = (
                    <BlockView
                      key={i}
                      block={rendered}
                      data-block-index={i}
                      data-source-start={
                        contentIndex ? contentIndex.blockStartOffsets[i]! + startCut : undefined
                      }
                      measurementProjection={measurementProjection || undefined}
                      {...slices}
                    />
                  );
                  if (blockFrame !== undefined) {
                    return (
                      <BlockPathContext.Provider key={i} value={childFrame ? [i] : EMPTY_PATH}>
                        {blockFrame(i, blockEl)}
                      </BlockPathContext.Provider>
                    );
                  }
                  // Issue #244 — the in-flow boundary slot rides directly after
                  // its block (one keyed fragment so the list stays keyed); a
                  // body WITHOUT the slot renders byte-identically.
                  if (boundarySlot !== undefined && i === boundarySlot.afterBlockIndex) {
                    return [
                      blockEl,
                      <Fragment key={`${i}-boundary-slot`}>{boundarySlot.node}</Fragment>,
                    ];
                  }
                  return blockEl;
                })}
              {blockWindow?.startFootnote !== undefined || blockWindow?.includeFootnotes ? (
                // Issue #235 — the footnote window's measurement rows: id-less,
                // chrome-free list items carrying data-footnote-index. The row set
                // is the scope's CANONICAL rows (the substrate's non-empty bodies
                // — empty bodies spend no offset and are not rows), so the
                // measurer's row count aligns with the engine's walk exactly.
                (() => {
                  const rows = footnoteRows(article).filter(
                    (row) =>
                      row.index >= (blockWindow.startFootnote ?? 0) &&
                      row.index < (blockWindow.endFootnote ?? article.footnotes.length),
                  );
                  if (rows.length === 0) return null;
                  return (
                    <section aria-label="Footnotes">
                      <ol>
                        {rows.map((row) => {
                          const fn = article.footnotes[row.index]!;
                          // Boundary rows project the window's intra-row slice
                          // through the ONE shared primitive — the SAME rule the
                          // body blocks follow (issues #233/#235): measurement
                          // stays bounded to the window, and the engine's
                          // slice-local line-box rebase addresses exactly this
                          // rendered stream.
                          const isHead = row.index === blockWindow.startFootnote;
                          const isTail = row.index === blockWindow.endFootnote! - 1;
                          const startCut = isHead ? (blockWindow.startFootnoteGrapheme ?? 0) : 0;
                          const endCut = isTail
                            ? (blockWindow.endFootnoteGrapheme ?? undefined)
                            : undefined;
                          const resolved = resolveBlockSlice(
                            footnoteBodyBlock(fn, article.lang),
                            startCut,
                            endCut ?? Number.POSITIVE_INFINITY,
                            article.lang,
                          );
                          return (
                            <li key={fn.id} data-footnote-index={row.index}>
                              <FootnoteBodyContent body={resolved} />{" "}
                              {/* Review S6 — the visible paged note's return
                              chrome, as inert text, so the row measures
                              what the page will show. */}
                              <FootnoteReturns
                                article={article}
                                footnoteId={fn.id}
                                measurementProjection
                              />
                            </li>
                          );
                        })}
                      </ol>
                    </section>
                  );
                })()
              ) : !blockWindow &&
                (contentRange === undefined ||
                  contentRange.endOffset === contentIndex?.totalGraphemes) &&
                article.footnotes.length > 0 ? (
                <section aria-label="Footnotes">
                  <ol>
                    {article.footnotes.map((fn, footnoteIndex) => {
                      // fn.id is schema-locked to /^fn-\d+$/ (Plan 01 Task 2,
                      // Pitfall 4 — DOM-clobbering guard), so the derived suffix `n`
                      // is digits-only and safe in both the href fragment and the
                      // aria-label. React escapes text/attribute children; the
                      // react/no-danger rule forbids raw-HTML injection here.
                      // Issue #235: the measurement projection renders WITHOUT
                      // the li id — the visible page is the only place fn-N exists.
                      // Issue #57: tabIndex -1 lets a followed reference land
                      // focus ON the note; the returns are the shared chrome.
                      // Issue #65: note highlights (and the spoken word) slice
                      // against the note's canonical row; the content wrapper is
                      // capture's text boundary (the returns carry no coordinates).
                      const body = footnoteBodyBlock(fn, article.lang);
                      const row =
                        highlightIndex === null
                          ? undefined
                          : footnoteRows(article).find((r) => r.index === footnoteIndex);
                      const noteSlices =
                        row === undefined
                          ? {}
                          : blockViewSlices(
                              sliceBlockHighlights({
                                block: body,
                                origin: row.start,
                                visibleLen: row.length,
                                highlights: effectiveHighlights,
                                lang: article.lang,
                              }),
                            );
                      return (
                        <li
                          key={fn.id}
                          id={measurementProjection ? undefined : fn.id}
                          tabIndex={measurementProjection ? undefined : -1}
                        >
                          <FootnoteBodyContent
                            body={body}
                            highlightSlices={noteSlices.highlightSlices}
                            childHighlightSlices={noteSlices.childHighlightSlices}
                            contentWrapper
                          />{" "}
                          <FootnoteReturns
                            article={article}
                            footnoteId={fn.id}
                            // Issue #70 — the Correction view's returns are inert
                            // text too (the measurement anatomy: no links).
                            measurementProjection={measurementProjection || inertInteractions}
                          />
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ) : null}
            </ChildFrameContext.Provider>
          </LegacyReferenceAnchorsContext.Provider>
        </InertInteractionContext.Provider>
      </MeasurementProjectionContext.Provider>
    );
  },
  // Comparator: re-render only when the article identity, the explicit
  // highlights prop identity, or the spokenRange identity changes. Absent
  // highlights (undefined) on both sides compare equal — the scrolling body
  // re-renders via its context subscription when live highlights change,
  // NOT via this prop path. Context updates bypass memo entirely, so
  // highlight changes keep working. spokenRange (issue #42) changes identity
  // per spoken word while playback runs and is referentially stable
  // (null) otherwise — threading it here keeps the marker live without
  // re-rendering for unrelated owner state.
  (prev, next) =>
    prev.article === next.article &&
    prev.blockWindow === next.blockWindow &&
    prev.highlights === next.highlights &&
    prev.spokenRange === next.spokenRange &&
    prev.spokenSentenceRange === next.spokenSentenceRange &&
    prev.measurementProjection === next.measurementProjection &&
    prev.contentRange === next.contentRange &&
    prev.boundarySlot?.afterBlockIndex === next.boundarySlot?.afterBlockIndex &&
    prev.boundarySlot?.node === next.boundarySlot?.node &&
    prev.inertInteractions === next.inertInteractions &&
    prev.blockFrame === next.blockFrame &&
    prev.childFrame === next.childFrame &&
    prev.highlightOffsetMap === next.highlightOffsetMap,
);
