// src/reader/TocPanel.tsx
// Phase 18 Plan 18-02 — the non-modal table-of-contents panel (ORNT-01/03/
// 04/05). The FIRST non-dialog overlay in the codebase (D18-01 deliberately
// breaks the 5-dialog precedent): a `popover="manual"` container — top-layer
// rendering with NO native light-dismiss, NO focus trap, NO inert backdrop,
// and — critically — NO dialog semantics claimed anywhere on the surface (no
// dialog role, no modal state, no popup hint attribute; Pitfall 3 — the
// NotePopover VoiceOver blocker history forbids claiming dialog semantics on
// a non-modal surface).
//
// Ownership split (UI-SPEC §Interaction rules 1-9):
//   - THIS component: rendering the labeled nav (`h2 Contents` + `nav
//     aria-label="Table of contents"`), the nested semantic list from
//     deriveToc depth transitions, the aria-current mapping (the shared
//     sectionSpy with the "h2, h3, h4, h5, h6" selector — D18-12), the
//     honest headingless note (D18-13), open-time focus + panel-owned
//     internal scroll (D18-15), and the hand-rolled Escape routing.
//   - The PARENT (ArticleView, the tag-popover seam adapted): the controlled
//     open state (showPopover/hidePopover sync), the ONE toggle-event close
//     seam (state reset + focus restore to the trigger), the
//     outside-click dismissal, and the mode-aware jump handler.
//
// Entry honesty (ORNT-04): entry text renders as React text children
// (auto-escaped — T-18-01; content is already Zod- + DOMPurify-sanitized at
// ingest), duplicates render AS-IS with identical text (D18-11), and entries
// NEVER truncate — no ellipsis, no line clamp (hidden destination text would
// be silent garbage). Activations are ALWAYS intercepted (preventDefault on
// click + Enter — Pitfall 4: the hash router never re-parses; the
// fragment-only hrefs are defense-in-depth because the shipped fragment
// guard blocks non-#/ hashes from setView).
//
// Zero motion: open/close is an instant state change (A11Y-06 / UI-SPEC
// rule 15) — no transition/animation properties on any toc-* selector.

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CanonicalArticle } from "../content/types";
import type { WorkStructure } from "../content/schema";
import {
  currentTocRowKey,
  deriveToc,
  TOP_OF_CHAPTER_TEXT,
  TOP_ROW_KEY,
  tocRowKey,
} from "../content/toc";
import type { TocEntry } from "../content/toc";
import { useSectionSpy } from "./sectionSpy";

/** D18-13 copy for the headingless note (UI-SPEC §Copywriting verbatim). */
const HEADINGLESS_NOTE = "This article has no headings.";

export interface TocPanelProps {
  /** The canonical article whose headings derive the TOC (render-time only). */
  article: CanonicalArticle;
  /**
   * The rendered <article> element (the shared sectionSpy scope). Null until
   * the article mounts; the spy re-runs when it transitions to non-null.
   */
  articleEl: HTMLElement | null;
  /**
   * Controlled open state (the parent's seam syncs showPopover/hidePopover). */
  open: boolean;
  /**
   * Plan 18-04 (D18-12 page-turn half): the reading geometry the shared spy
   * derives aria-current from. OPTIONAL — defaults to "scrolling" (the
   * original sentinel rule) so existing mounts (the RTL suite) are
   * unchanged. The parent passes its live effective mode.
   */
  mode?: "scrolling" | "paginated";
  /**
   * Issue #181: the open article is a chapter of a book — the Top entry
   * reads "Top of chapter" (it still lands on the open article's start).
   */
  isChapter?: boolean;
  /**
   * The open article's book — its chapters that imported, in book order
   * (CONTEXT.md **Contents entry**). When present and the open article is
   * among them, Contents lists the chapters with the open chapter's
   * headings nested beneath its row; the open chapter's own row IS its top
   * row (activating it runs onActivate with the Top entry). Other chapters
   * show only their title — their headings would mean loading every
   * chapter article.
   */
  book?: {
    openId: string;
    chapters: readonly { id: string; title: string }[];
    /** Choose another chapter: the parent opens it at its start. */
    onChooseChapter: (chapterId: string) => void;
  };
  /**
   * Issue #189: the open article's resolved work structure. When the author
   * named its chapters (a PDF outline or the publisher's index), Contents
   * lists them, each with its headings nested beneath it. Leave it out for
   * a book's chapter and for a chapter assignment: those keep their own
   * Contents.
   */
  structure?: WorkStructure | null;
  /**
   * Entry activation (click or Enter). The parent closes the panel through
   * its seam and runs the mode-aware D5-11 jump — the panel itself never
   * navigates.
   */
  onActivate: (entry: TocEntry) => void;
}

/** One rendered TOC row: the derived entry plus its nested children. */
interface TocNode {
  entry: TocEntry;
  children: TocNode[];
}

/**
 * Build the render tree from depth transitions: a deeper entry becomes a
 * child of its nearest shallower ancestor; a SKIPPED level (h2→h5) simply
 * deepens the child ul's data-depth — with NO invented intermediate entries
 * (D18-10). The Top entry and the first body entry are depth-0 siblings
 * (toc.ts's sentinel contract).
 */
function buildTocTree(entries: TocEntry[]): TocNode[] {
  const roots: TocNode[] = [];
  // stack[i].entry.depth === i — the open-ancestor chain.
  const stack: TocNode[] = [];
  for (const entry of entries) {
    const node: TocNode = { entry, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.entry.depth >= entry.depth) {
      stack.pop();
    }
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  }
  return roots;
}

/**
 * The current row's key (tocRowKey — a chapter row by its chapter, every
 * other row by its block; "b:-1" is Top), held outside
 * React state. Issue #182: a current-entry change used to be panel state, so
 * every change rebuilt the whole list's elements and reconciled every row
 * (~70 ms on a 1,000-entry work in a dev build — a long task in the middle
 * of a panel or article scroll). Each row subscribes to whether IT is
 * current, so a change renders exactly the two rows that flipped.
 */
interface CurrentEntryStore {
  get: () => string;
  set: (key: string) => void;
  subscribe: (listener: () => void) => () => void;
}

function createCurrentEntryStore(initial: string): CurrentEntryStore {
  let key = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => key,
    set: (next) => {
      if (next === key) return;
      key = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * One entry link — intercepted activation, aria-current token "true".
 * Issue #182: memoized with stable props, and subscribed to the current-entry
 * store for its own aria-current only, so a current-entry change re-renders
 * the two rows whose state flipped, not every row of a 1,000-entry list.
 * Every entry stays in the DOM (no virtualization, no collapsing —
 * screen-reader list counts, find-in-page and focus stability depend on it).
 */
const TocEntryLink = memo(function TocEntryLink({
  entry,
  label,
  store,
  onActivate,
}: {
  entry: TocEntry;
  label: string;
  store: CurrentEntryStore;
  onActivate: (entry: TocEntry) => void;
}) {
  const current = useSyncExternalStore(store.subscribe, () => store.get() === tocRowKey(entry));
  return (
    <a
      href={`#toc-${entry.blockIndex}`}
      aria-current={current ? "true" : undefined}
      onClick={(event) => {
        // Link semantics without router side effects (Pitfall 4). The
        // fragment-only href never parses — activation is always ours.
        event.preventDefault();
        onActivate(entry);
      }}
      onKeyDown={(event) => {
        // Enter interception: preventing default on keydown suppresses the
        // browser's synthesized click, so exactly ONE activation fires.
        if (event.key === "Enter") {
          event.preventDefault();
          onActivate(entry);
        }
      }}
    >
      {label}
    </a>
  );
});

/**
 * A chapter row other than the open one — a real chapter route, so a
 * modified click (new tab/window) keeps native behavior; an ordinary
 * activation is intercepted and handed to the parent, which lands the
 * chapter at its start. Never current: the reader's place is marked on one
 * row only, inside the open chapter.
 */
const TocChapterLink = memo(function TocChapterLink({
  chapterId,
  title,
  onChoose,
}: {
  chapterId: string;
  title: string;
  onChoose: (chapterId: string) => void;
}) {
  return (
    <a
      href={`#/article/${chapterId}`}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        onChoose(chapterId);
      }}
    >
      {title}
    </a>
  );
});

/**
 * TocPanel — the non-modal TOC surface. See the module header for the
 * ownership split against the parent's controlled seam.
 *
 * Issue #182 — memoized: the reader shell re-renders for reasons that never
 * concern the panel (scroll-driven progress, page-state mirrors), and the
 * panel's own state (the spy's current entry) stays inside it, so neither
 * side re-renders the other.
 */
const TocPanelImpl = forwardRef<HTMLDivElement, TocPanelProps>(function TocPanel(
  {
    article,
    articleEl,
    open,
    mode = "scrolling",
    isChapter = false,
    book,
    structure = null,
    onActivate,
  },
  ref,
) {
  // Derived entries are computed, never persisted (Pitfall 9 — zero
  // Dexie/schema involvement; the D-05 substrate read is render-time).
  const entries = useMemo(() => deriveToc(article, structure), [article, structure]);
  const tree = useMemo(() => buildTocTree(entries), [entries]);

  // aria-current mapping (D18-12): the shared spy (the SAME detection the
  // announcer consumes — selector-parameterized, never forked) reports the
  // current heading ELEMENT (issue #189: or a chapter's opening block); its
  // data-block-index maps to the row that marks the reader's place
  // (currentTocRowKey). Before any heading passes the sentinel (and on
  // headingless articles), the Top entry carries aria-current.
  //
  // Issue #182: the spy writes the current-entry store, never panel state —
  // a section change while reading (or while the panel scrolls) renders
  // only the two rows whose aria-current flipped (see CurrentEntryStore).
  const currentBlockIndex = useRef<number | null>(null);
  const [store] = useState(() => createCurrentEntryStore(TOP_ROW_KEY));
  const resolve = useCallback(
    // Above the first heading (no heading passed yet): Top is current.
    // Issue #189: inside a chapter before its first heading, its row is.
    () => store.set(currentTocRowKey(entries, currentBlockIndex.current)),
    [entries, store],
  );
  // Issue #189: the spy also watches where each chapter row starts, so the
  // chapter's row is the reader's place from its start — including a
  // chapter that opens on prose rather than on a printed heading.
  const spySelector = useMemo(() => {
    const starts = entries
      .filter((e) => e.chapterId !== undefined)
      .map((e) => `[data-block-index="${e.blockIndex}"]`);
    return ["h2, h3, h4, h5, h6", ...starts].join(", ");
  }, [entries]);
  // A new article's entries re-resolve the key before paint.
  useLayoutEffect(resolve, [resolve]);
  useSectionSpy({
    articleEl,
    selector: spySelector,
    mode,
    // The reported element is a heading or, issue #189, a chapter's
    // opening block (see spySelector).
    onCurrent: (reached) => {
      const idx = Number(reached.dataset.blockIndex);
      if (!Number.isFinite(idx)) return;
      currentBlockIndex.current = idx;
      resolve();
    },
    // Back above the first heading (or onto a page no heading contains):
    // Top is current again, not the last section reported.
    onNone: () => {
      currentBlockIndex.current = null;
      resolve();
    },
  });

  // Internal ref for the panel element (Escape routing + open-focus +
  // open-scroll). Merged with the parent's forwarded ref so the parent's
  // seam can drive showPopover/hidePopover + the toggle listener.
  const panelRef = useRef<HTMLDivElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
    },
    [ref],
  );

  // Open behavior (UI-SPEC rules 9-10, D18-15): focus moves to the
  // aria-current entry (or the first entry), and the panel scrolls
  // INTERNALLY to bring that entry toward vertical center. The rAF defers
  // one frame so the parent's showPopover() commit (parent effects run
  // after child effects in the same commit) lands first — the entries are
  // focusable once the popover is in the top layer.
  //
  // D18-15: the scroll is offsetTop/scrollTop arithmetic on the panel
  // element ONLY — the element method that scrolls ANCESTORS is forbidden
  // here; opening the panel must never produce page-level scroll
  // side effects.
  useEffect(() => {
    if (!open) return;
    const rafId = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target =
        panel.querySelector<HTMLElement>('[aria-current="true"]') ??
        panel.querySelector<HTMLElement>("a");
      if (!target) return;
      target.focus();
      panel.scrollTop = Math.max(
        0,
        target.offsetTop - (panel.clientHeight - target.offsetHeight) / 2,
      );
    });
    return () => cancelAnimationFrame(rafId);
  }, [open]);

  // Manual Esc (UI-SPEC rule 3 — the ONLY hand-rolled key handling this
  // phase): popover="manual" gets no native light dismiss, so Escape is
  // routed through hidePopover() — every close path funnels into the
  // parent's ONE toggle-event seam (state reset + focus restore).
  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      panelRef.current?.hidePopover();
    }
  }, []);

  // A stable activation for the memoized rows: the latest parent handler,
  // read at activation time.
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const activate = useCallback((entry: TocEntry) => onActivateRef.current(entry), []);
  const onChooseChapterRef = useRef(book?.onChooseChapter);
  onChooseChapterRef.current = book?.onChooseChapter;
  const chooseChapter = useCallback((id: string) => onChooseChapterRef.current?.(id), []);
  // Book mode only when the open article is one of the listed chapters (a
  // chapter outside the record falls back to its own headings).
  const bookChapters =
    book !== undefined && book.chapters.some((c) => c.id === book.openId) ? book.chapters : null;
  const openChapterId = book?.openId;

  /** The nested ul list. Each li carries its entry's depth as data-depth —
   *  the per-depth indent hook (a skipped level indents deeper than a
   *  direct child, and mixed-depth siblings under one parent — h2→h5 then
   *  h3 — each get their exact depth; a single ul-level indent cannot
   *  express that). Issue #182: built once per tree — the panel opening and
   *  closing and every current-entry change reuse the same element tree, so
   *  React skips the whole list. */
  const list = useMemo(() => {
    const renderList = (nodes: TocNode[]): React.ReactNode => (
      <ul className="toc-list">
        {nodes.map((node) => (
          <li key={tocRowKey(node.entry)} data-depth={node.entry.depth}>
            <TocEntryLink
              entry={node.entry}
              label={
                node.entry.blockIndex === -1 && isChapter ? TOP_OF_CHAPTER_TEXT : node.entry.text
              }
              store={store}
              onActivate={activate}
            />
            {node.children.length > 0 && renderList(node.children)}
          </li>
        ))}
      </ul>
    );
    if (bookChapters !== null) {
      // The open chapter's row is the Top entry under the chapter's title;
      // its headings (the tree's other roots) nest beneath it.
      const top = tree.find((node) => node.entry.blockIndex === -1);
      const headings = tree.filter((node) => node.entry.blockIndex !== -1);
      return (
        <ul className="toc-list">
          {bookChapters.map((chapter) =>
            chapter.id === openChapterId && top !== undefined ? (
              <li key={chapter.id} data-depth={0} className="toc-chapter toc-chapter-open">
                <TocEntryLink
                  entry={top.entry}
                  label={chapter.title}
                  store={store}
                  onActivate={activate}
                />
                {headings.length > 0 && renderList(headings)}
              </li>
            ) : (
              <li key={chapter.id} data-depth={0} className="toc-chapter">
                <TocChapterLink
                  chapterId={chapter.id}
                  title={chapter.title}
                  onChoose={chooseChapter}
                />
              </li>
            ),
          )}
        </ul>
      );
    }
    return renderList(tree);
  }, [tree, store, isChapter, activate, bookChapters, openChapterId, chooseChapter]);

  return (
    <div ref={setRefs} popover="manual" className="toc-panel" onKeyDown={handleKeyDown}>
      <h2 className="toc-title">Contents</h2>
      {/* D18-13: the headingless article IS the empty state — the honest
            note below the title, same chrome, never a refusal. */}
      {entries.length === 1 && bookChapters === null && (
        <p className="toc-empty">{HEADINGLESS_NOTE}</p>
      )}
      <nav aria-label="Table of contents">{list}</nav>
    </div>
  );
});

export const TocPanel = memo(TocPanelImpl);
