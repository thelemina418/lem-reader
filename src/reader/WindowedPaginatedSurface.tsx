// Long-prose adapter: one canonical article, bounded measurement DOM, and
// the SAME paginator/renderer as short works. No persisted window or page IDs.
//
// Issue #213 / ADR 0024 — layout-window edges are invisible. Window edges
// start where blockWindows cut the source, but they MOVE to page starts as
// windows are laid out: an open-ended window (one with a successor of the
// same row kind) never publishes its last page; that page's start becomes
// the edge and its source joins the next window, which lays it out again
// from the page start and keeps filling (seamWindows / trailingPageSeam in
// blockWindow.ts). The re-cut list lives in `windows` for this mount, so a
// window is never laid out from a stale edge twice.
//
// A window whose end moved keeps being MEASURED over the source it had when
// its seam was found (`measuredScopes`): re-measuring that same scope yields
// the same pages and drops the same last page, so the edge is idempotent and
// a revisited window never shrinks a page per visit. Pages after the first
// laid-out window match a single pass from where the chain began. A deep
// jump begins its chain at its window's start; turning back across that
// start lays out the previous window, moves the edge to that window's last
// page start, and lands on the page that now holds the target passage — the
// page on screen is never reflowed under the reader.
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { articleGraphemeIndex, footnoteRows } from "../content/normalizeText";
import { footnoteAnchorOffset } from "./footnoteAnchors";
import { ArticleBody } from "../content/render/BlockRenderer";
import { useMeasurement } from "../measurement/useMeasurement";
import { yieldToMain } from "../measurement/domMeasurer";
import {
  blockWindowForOffset,
  readingWindows,
  blockWindows,
  coldMountChunks,
  hasWholeArticlePagination,
  cursorGlobalOffset,
  refineWindow,
  sameWindow,
  seamWindows,
  BlockWindowSchema,
  windowGlobalEnd,
  windowGlobalStart,
} from "../pagination/blockWindow";
import type { BlockWindow, SeamPlan } from "../pagination/blockWindow";
import type { PageFragment, SourceCursor } from "../pagination/types";
import { fragmentContainingOffset, pageStartGlobalOffset } from "../pagination/anchor";
import { focusNewPageTop } from "./PageTurnControls";
import { PaginatedSurface, PREPARATION_CEILING_MS } from "./PaginatedSurface";
import { useAssetsResolved } from "../content/assets/AssetProvider";
import { acknowledgePaginationTurn } from "./paginationTurnReceipt";
import type {
  AnchorChangeCause,
  PaginatedSurfaceHandle,
  PaginatedSurfaceProps,
  PageState,
  PageTurnResult,
} from "./PaginatedSurface";
import { isSameText } from "../content/sameText";

const NO_HIGHLIGHTS = Object.freeze([]);
// Issue #238 — hasPreviousWindow / hasNextWindow / onBoundaryTurn stay in
// the props type: they are the host's BOOK-level contract (a neighboring
// existing chapter exists; turn past this chapter's true end), OR-ed with
// the adapter's internal window availability. A layout-window end is not a
// chapter end — internal crossings never consult the outer seam.
// Issue #244 — `windows` is the host's ASSIGNMENT contract: the clamped
// source windows of a chapter assignment (assignmentWindows) replace the
// whole-article derivation, so the adapter reads a bounded work. Absent →
// blockWindows(article) exactly as before. The host memoizes the list
// (reference-stable); a changed identity re-binds the adapter's windows and
// re-measures its current scope (the continue-the-work expansion).
type Props = Omit<PaginatedSurfaceProps, "trustedView" | "onPageSettled" | "onCapacity"> & {
  windows?: readonly BlockWindow[];
};

interface PendingJump {
  range: BlockWindow;
  offset: number;
  resolve: (result: PageTurnResult | null) => void;
  promise: Promise<PageTurnResult | null>;
}

export const WindowedPaginatedSurface = forwardRef<PaginatedSurfaceHandle, Props>(
  function WindowedPaginatedSurface(props, ref) {
    const { article, articleEl, initialAnchorOffset = 0 } = props;
    const propsRef = useRef(props);
    propsRef.current = props;
    // Initial windows bound source work. Capacity evidence can refine them
    // further, without changing the article or forgetting a successful prefix.
    // Issue #244 — an assignment open derives from the host's clamped
    // assignment windows instead of the whole-article tiling.
    const [windows, setWindows] = useState(() => props.windows ?? readingWindows(article));
    const windowsRef = useRef(windows);
    // The assignment contract can CHANGE within a mount (continue-the-work
    // clears the assignment: the clamped list swaps for the whole-article
    // tiling without a remount — the surface key is the article id). The
    // re-bind effect lives after the methods table (it re-anchors through
    // the ONE requestOffset seam).
    const [range, setRange] = useState(() =>
      // Issue #244 — the initial scope resolves against the SAME window list
      // the adapter reads (an assignment's clamped list, else the whole-
      // article tiling): measuring the article's first window while the
      // adapter owns the assignment's windows would measure the wrong
      // source range and commit a page from outside the assignment.
      blockWindowForOffset(article, initialAnchorOffset, windows),
    );
    const measurementRef = useRef<HTMLDivElement | null>(null);
    const child = useRef<PaginatedSurfaceHandle | null>(null);
    const pending = useRef<PendingJump | null>(null);
    // Issue #213 — window start offset → the wider source scope that window
    // is measured over since its trailing edge moved to a page start (see
    // the module header). Cleared when the window list is re-bound.
    const measuredScopes = useRef(new Map<number, BlockWindow>());
    const settledPage = useRef<{ pages: PageFragment[]; page: number } | null>(null);
    const anchor = useRef(
      Math.max(0, Math.min(initialAnchorOffset, articleGraphemeIndex(article).totalGraphemes)),
    );
    const alive = useRef(true);
    const intent = useRef(0);
    // Issue #303 — cooperative cold mount. #301 admits works up to 256k
    // graphemes as ONE whole-work scope; mounting that scope's hidden
    // measurement projection in one synchronous pass doubled the cold-open
    // longtask (237–291ms vs the 250ms tripwire; pre-#301 healthy max
    // ~141ms). Above the pre-#301 admission bound the projection mounts in
    // block-aligned chunks, one task each (the 260820 slicing invariant,
    // restored at the mount seam); the scope — and the publication's
    // whole-work numbering — stays exactly what readingWindows admitted.
    // null = not oversized: the projection mounts whole, byte-identical to
    // the pre-#303 path.
    const coldChunks = useMemo(() => coldMountChunks(article, range), [article, range]);
    // The mounted-chunk count belongs to the chunks IDENTITY (not the
    // component): a scope flip re-mounts from chunk 1 in the SAME commit
    // that swaps the windows, never [old count] chunks of a NEW scope in
    // one task. Adjust-during-render on identity change — the same pattern
    // useMeasurement uses to reset a foreign trusted view.
    const [coldMount, setColdMount] = useState<{
      chunks: readonly BlockWindow[] | null;
      mounted: number;
    }>({ chunks: coldChunks, mounted: 1 });
    if (coldMount.chunks !== coldChunks) {
      setColdMount({ chunks: coldChunks, mounted: 1 });
    }
    // Advance one chunk per cooperative yield: every chunk's render+commit
    // is its own sub-budget task, and the alive flag drops a stale
    // continuation (unmount/scope flip) without touching fresh state.
    useEffect(() => {
      const { chunks, mounted } = coldMount;
      if (chunks === null || mounted >= chunks.length) return;
      let live = true;
      void yieldToMain().then(() => {
        if (!live) return;
        setColdMount((s) =>
          s.chunks === chunks && s.mounted < chunks.length ? { chunks, mounted: s.mounted + 1 } : s,
        );
      });
      return () => {
        live = false;
      };
    }, [coldMount]);
    // Measurement starts only when the scope's projection is fully mounted:
    // passing the window early would run the engine against a partial
    // projection (its alignment guard silently skips — and nothing re-fires
    // the scope measure when the last chunk lands).
    const projectionMounted = coldChunks === null || coldMount.mounted >= coldChunks.length;
    // Issue #205 — the chapter is prepared before its first pass: the figure
    // URLs must exist (so the projection's images can decode) and the
    // preparation ceiling counts from this mount, measurement included.
    const assetsResolved = useAssetsResolved();
    const [preparationDeadline] = useState(() => performance.now() + PREPARATION_CEILING_MS);
    const { trustedView } = useMeasurement(
      article,
      measurementRef,
      projectionMounted && assetsResolved ? range : undefined,
      props.diagnostics,
      props.paginationRetryEpoch,
      // Issue #205 — the first scope measured ahead (next-chapter prepare),
      // offered only when it is the scope this surface opens on;
      // useMeasurement adopts it only for this exact text and inputs.
      props.preparedView?.scope && sameWindow(props.preparedView.scope, range)
        ? props.preparedView
        : null,
    );

    function windowFor(offset: number): BlockWindow {
      return blockWindowForOffset(article, offset, windowsRef.current);
    }

    function displayedRange(): BlockWindow | null {
      // The window whose start is the committed pages' measured scope start
      // (every scope's pages begin at its start; footnote scopes included —
      // issue #235). Issue #213: when a seam has since moved that window's
      // start, the pages on screen belong to no current window (null) until
      // the window that now owns their passage commits.
      const firstPage = child.current?.getPages()?.[0];
      const scope = child.current?.getPagesScope?.();
      if (!firstPage || firstPage.blocks.length === 0 || !scope) return null;
      const start = windowGlobalStart(article, scope);
      const owner = windowFor(start);
      return windowGlobalStart(article, owner) === start ? owner : null;
    }

    function getState(): PageState | null {
      const state = child.current?.getState();
      const current = displayedRange();
      if (!state || !current) return null;
      // Issue #236 — the CURRENT page's canonical start: the ONE orientation
      // currency. The window's own start is not it (the reader may be pages
      // into the window), and the child's state.anchorOffset already carries
      // the committed page's start for the full-document path.
      const pages = child.current?.getPages();
      const currentPage = pages?.[state.page - 1];
      return {
        ...state,
        atStart: sameWindow(current, windowsRef.current[0]!) && state.page === 1,
        atEnd: sameWindow(current, windowsRef.current.at(-1)!) && state.page === state.total,
        inLastScope: sameWindow(current, windowsRef.current.at(-1)!),
        scopeLabel: hasWholeArticlePagination(article, current, pages ?? [])
          ? undefined
          : "overall-progress",
        windowStart: current.startBlock,
        anchorOffset:
          currentPage !== undefined
            ? pageStartGlobalOffset(article, currentPage)
            : state.anchorOffset,
      };
    }

    function containsOffset(offset: number): boolean {
      const current = displayedRange();
      return current !== null && sameWindow(current, windowFor(offset));
    }

    /** Issue #213 — the scope a window is measured over (module header). */
    function measuredScopeFor(target: BlockWindow): BlockWindow {
      const measured = measuredScopes.current.get(windowGlobalStart(article, target));
      return measured && windowGlobalEnd(article, measured) > windowGlobalEnd(article, target)
        ? measured
        : target;
    }

    function selectRange(target: BlockWindow): void {
      const scope = measuredScopeFor(target);
      setRange((current) => (sameWindow(current, scope) ? current : scope));
    }

    function requestOffset(
      offset: number,
      cause: AnchorChangeCause = "navigation",
    ): Promise<PageTurnResult | null> {
      offset = Math.max(0, Math.min(offset, articleGraphemeIndex(article).totalGraphemes));
      const target = windowFor(offset);
      anchor.current = offset;
      // A cross-window jump is navigation even if its destination initially
      // renders on page 1 (so the child never performs an intra-window turn).
      propsRef.current.onAnchorChange?.(offset, cause);
      // Spoken-word updates may retarget a pending source window without
      // restarting measurement or losing its original completion promise.
      if (pending.current && sameWindow(pending.current.range, target)) {
        const jump = pending.current;
        jump.offset = offset;
        if (
          settledPage.current?.pages === child.current?.getPages() &&
          settledPage.current?.page === child.current?.getState()?.page
        )
          handleSettled();
        return jump.promise;
      }
      pending.current?.resolve(null);
      let resolve!: PendingJump["resolve"];
      const promise = new Promise<PageTurnResult | null>((done) => {
        resolve = done;
      });
      pending.current = { range: target, offset, promise, resolve };
      if (containsOffset(offset)) {
        // Cancel a superseded request while retaining the canonical refined
        // scope (the last valid prefix stays mounted until measurement commits).
        selectRange(target);
        const pages = child.current?.getPages();
        const result = pages
          ? child.current?.turnToPage(fragmentContainingOffset(pages, offset, article), offset)
          : null;
        if (
          result &&
          !result.moved &&
          settledPage.current?.pages === pages &&
          settledPage.current?.page === result.page
        )
          handleSettled();
      } else {
        selectRange(target);
      }
      return promise;
    }

    async function turnAsync(direction: "next" | "previous"): Promise<PageTurnResult | null> {
      const state = child.current?.getState();
      const current = displayedRange();
      if (!state || !current) return null;
      if (pending.current) return pending.current.promise;
      const generation = ++intent.current;
      const inside = direction === "next" ? state.page < state.total : state.page > 1;
      if (inside) {
        const result = child.current!.turn(direction);
        return result ? { ...getState()!, moved: result.moved } : null;
      }
      const index = windowsRef.current.findIndex((w) => sameWindow(w, current));
      const neighbor = windowsRef.current[index + (direction === "next" ? 1 : -1)];
      if (!neighbor) {
        // Issue #238 — no window neighbor means the TRUE chapter boundary:
        // the host (ArticleView) owns the turn from here, gated on the SAME
        // availability the child chevrons render (a host without a next
        // chapter never delegates — back-compat for standalone works). The
        // chapter handoff swaps the article; this surface's promise
        // honestly reports a non-move (the child never turned) and the
        // host's arrival effect owns focus + the boundary landing.
        const outward =
          direction === "next"
            ? propsRef.current.hasNextWindow
            : propsRef.current.hasPreviousWindow;
        if (outward) propsRef.current.onBoundaryTurn?.(direction);
        return { ...getState()!, moved: false };
      }
      propsRef.current.onUserTurn?.();
      const result = await requestOffset(
        direction === "next"
          ? windowGlobalStart(article, neighbor)
          : windowGlobalEnd(article, neighbor) - 1,
      );
      if (generation !== intent.current || !alive.current) return null;
      if (result?.moved) acknowledgePaginationTurn(article, direction);
      return result;
    }

    function handleCapacity(scope: BlockWindow, cursor: SourceCursor): void {
      const sourceStart = windowGlobalStart(article, scope);
      const index = windowsRef.current.findIndex(
        (w) => windowGlobalStart(article, w) === sourceStart,
      );
      const current = windowsRef.current[index];
      if (!current) return; // stale measurement from an abandoned scope
      // Issue #213 — a refined window is measured over its own source again.
      measuredScopes.current.delete(sourceStart);
      // The ONE cursor→offset conversion (issue #235: footnote cursors read
      // their footnote row's canonical start, never a block prefix sum).
      const cut = cursorGlobalOffset(article, cursor);
      // Repeated evidence for an already-refined scope is not another split.
      if (cut >= windowGlobalEnd(article, current)) return;
      const refined = current.includeFootnotes
        ? blockWindows(article)
        : refineWindow(article, current, cursor);
      if (!refined) {
        propsRef.current.diagnostics.emit({
          kind: "dom-fallback",
          ts: new Date().toISOString(),
          reason: "unsupported-capacity-continuation",
        });
        return;
      }
      const next = [
        ...windowsRef.current.slice(0, index),
        ...refined,
        ...windowsRef.current.slice(index + 1),
      ];
      windowsRef.current = next;
      setWindows(next);
      const jump = pending.current;
      if (jump) {
        const target = windowFor(jump.offset);
        jump.range = target;
        // A deep jump can require several bounded passes. Retain its promise
        // and precise original offset until the containing refinement settles.
        selectRange(target);
      } else if (
        (current.includeFootnotes || anchor.current >= cut) &&
        anchor.current >= sourceStart &&
        anchor.current < windowGlobalEnd(article, scope)
      ) {
        // Whole-scope fallback can produce many tiles before the capacity cut.
        // Re-resolve the canonical passage, not just the first retained tile.
        void requestOffset(anchor.current, "layout");
      } else if (anchor.current >= sourceStart && anchor.current < cut) {
        // Ordinary refinement retains the entire prefix in its first window;
        // keep it usable without introducing a pending navigation.
        selectRange(refined[0]!);
      }
    }

    /**
     * Issue #213 — the passage this surface is resolving: a pending jump's
     * precise offset, else the reading position.
     */
    function resolvingOffset(): number {
      return pending.current?.offset ?? anchor.current;
    }

    /** Issue #213 — will the window edge after `scope` move to `cursor`? */
    function planSeam(scope: BlockWindow, cursor: SourceCursor): SeamPlan | null {
      if (!seamWindows(article, windowsRef.current, scope, cursor)) return null;
      const passage = resolvingOffset();
      return {
        holdsPassage:
          passage >= cursorGlobalOffset(article, cursor) &&
          passage < windowGlobalEnd(article, scope),
      };
    }

    /**
     * Issue #213 — the surface published `scope` without its last page; move
     * the window edge to that page's start so the next window lays it out
     * again and keeps filling. Runs after the trimmed pages committed.
     */
    function handleSeam(scope: BlockWindow, cursor: SourceCursor): void {
      const next = seamWindows(article, windowsRef.current, scope, cursor);
      if (!next) return;
      const start = windowGlobalStart(article, scope);
      const cut = cursorGlobalOffset(article, cursor);
      if (cut > start) {
        measuredScopes.current.set(start, BlockWindowSchema.parse(scope));
      } else {
        // A one-page window merged into its successor: the merged window is
        // measured over its own (wider) source.
        measuredScopes.current.delete(start);
      }
      if (next !== windowsRef.current) {
        windowsRef.current = next;
        setWindows(next);
      }
      // The SAME passage planSeam judged (no state changes in between), so a
      // held publication always gets its next window loaded here.
      const jump = pending.current;
      if (jump) {
        // The dropped page may hold the jump's passage: chase it into the
        // window that now owns it, keeping the original promise.
        const target = windowFor(jump.offset);
        jump.range = target;
        selectRange(target);
      } else if (anchor.current >= cut && anchor.current < windowGlobalEnd(article, scope)) {
        // The reader's passage was on the dropped page (or the merged
        // window must be measured whole): re-resolve it in its new window.
        void requestOffset(anchor.current, "layout");
      } else if (cut === start) {
        // A merged window always re-measures whole: its one published page
        // must not stand for the successor's source it now also owns.
        selectRange(windowFor(start));
      }
    }

    function handleSettled(): void {
      const pages = child.current?.getPages();
      const state = child.current?.getState();
      if (!pages || !state) return;
      settledPage.current = { pages, page: state.page };
      const jump = pending.current;
      const current = displayedRange();
      if (!jump || !current || !sameWindow(jump.range, current)) return;
      const tail = pages.at(-1)?.blocks.at(-1);
      if (!tail) return;
      const index = articleGraphemeIndex(article);
      const rowLength =
        tail.footnoteIndex === undefined
          ? index.perBlockLengths[tail.blockIndex]
          : footnoteRows(article).find((row) => row.index === tail.footnoteIndex)?.length;
      // A complete row owns its trailing canonical separator too. Previous
      // targets windowEnd - 1, which can be that separator rather than text.
      // A capacity-truncated row must still wait for the missing text.
      const coveredEnd =
        cursorGlobalOffset(article, { ...tail, startGrapheme: tail.endGrapheme }) +
        (tail.endGrapheme === rowLength ? 1 : 0);
      if (coveredEnd < Math.min(jump.offset + 1, index.totalGraphemes)) return;
      const pageIndex = fragmentContainingOffset(pages, jump.offset, article);
      // Even when the page already shows the passage, pin the child's anchor to
      // it: a later re-layout must keep the passage, not this page's head
      // (issue #298 — a resize during a window crossing lost the turn).
      child.current?.turnToPage(pageIndex, jump.offset);
      if (state.page !== pageIndex + 1) return; // wait for this page's live overflow check
      pending.current = null;
      jump.resolve({ ...getState()!, moved: true });
    }

    function currentPageShows(offset: number): boolean {
      const pages = child.current?.getPages();
      const page = child.current?.getState()?.page;
      const current = page === undefined ? undefined : pages?.[page - 1];
      return (
        !!pages &&
        !!current &&
        offset >= pageStartGlobalOffset(article, current) &&
        fragmentContainingOffset(pages, offset, article) === page! - 1
      );
    }

    function reportAnchor(offset: number, cause: AnchorChangeCause): void {
      const current = displayedRange();
      if (pending.current && (!current || !sameWindow(current, pending.current.range))) return;
      // The latest committed page is also the anchor for any later capacity
      // correction. Never chase an obsolete initial/jump offset after a turn.
      // A capacity prefix cannot replace a restore target it has not reached.
      const pages = child.current?.getPages();
      const last = pages?.at(-1)?.blocks.at(-1);
      if (
        cause === "layout" &&
        last &&
        cursorGlobalOffset(article, { ...last, startGrapheme: last.endGrapheme }) <= anchor.current
      )
        return;
      // Issue #298 — a re-layout that still shows the passage keeps it as the
      // anchor. Adopting each interim page's head would drift backwards, and
      // the next re-layout could then leave the passage behind.
      if (cause !== "layout" || !currentPageShows(anchor.current)) anchor.current = offset;
      propsRef.current.onAnchorChange?.(offset, cause);
    }

    function boundaryTurn(direction: "next" | "previous"): void {
      const active = document.activeElement;
      const onControl =
        active instanceof Element &&
        active.closest(".page-turn,.mode-toggle,.gear-button") !== null;
      void turnAsync(direction).then((result) => {
        if (result?.moved && alive.current && !onControl) focusNewPageTop(articleEl);
      });
    }

    // Stable callbacks matter: changing their identities must not republish
    // anchors (or feed read-aloud state updates back into a render loop).
    const methods = useRef({
      getState,
      containsOffset,
      requestOffset,
      turnAsync,
      handleCapacity,
      planSeam,
      handleSeam,
      handleSettled,
      reportAnchor,
      boundaryTurn,
    });
    methods.current = {
      getState,
      containsOffset,
      requestOffset,
      turnAsync,
      handleCapacity,
      planSeam,
      handleSeam,
      handleSettled,
      reportAnchor,
      boundaryTurn,
    };
    // Issue #244 — the assignment windows contract (see the state init):
    // a changed identity re-binds the windows and re-measures the current
    // anchor's scope in the NEW list. Refinements made under the old list
    // are discarded (the new list re-derives its own on capacity evidence).
    const windowsPropRef = useRef(props.windows);
    useEffect(() => {
      if (props.windows === windowsPropRef.current) return;
      windowsPropRef.current = props.windows;
      const next = props.windows ?? readingWindows(article);
      measuredScopes.current.clear();
      windowsRef.current = next;
      setWindows(next);
      void methods.current.requestOffset(anchor.current, "layout");
    }, [props.windows, article]);
    const onCapacity = useCallback(
      (scope: BlockWindow, cursor: SourceCursor) => methods.current.handleCapacity(scope, cursor),
      [],
    );
    const planSeamCallback = useCallback(
      (scope: BlockWindow, cursor: SourceCursor) => methods.current.planSeam(scope, cursor),
      [],
    );
    const onSeam = useCallback(
      (scope: BlockWindow, cursor: SourceCursor) => methods.current.handleSeam(scope, cursor),
      [],
    );
    const onPageSettled = useCallback(() => methods.current.handleSettled(), []);
    const onAnchorChange = useCallback(
      (offset: number, cause: AnchorChangeCause) => methods.current.reportAnchor(offset, cause),
      [],
    );
    const onBoundaryTurn = useCallback(
      (direction: "next" | "previous") => methods.current.boundaryTurn(direction),
      [],
    );
    useImperativeHandle(
      ref,
      () => ({
        turn: (direction) => {
          const state = child.current?.getState();
          if (!state) return null;
          if (
            (direction === "next" && state.page < state.total) ||
            (direction === "previous" && state.page > 1)
          ) {
            return child.current!.turn(direction);
          }
          void methods.current.turnAsync(direction);
          return null;
        },
        turnAsync: (direction) => methods.current.turnAsync(direction),
        turnToPage: (index) => child.current?.turnToPage(index) ?? null,
        goToOffset: (offset, onSettled) => {
          const generation = ++intent.current;
          void methods.current.requestOffset(offset).then((result) => {
            if (result && alive.current && generation === intent.current) onSettled?.();
          });
        },
        containsOffset: (offset) => methods.current.containsOffset(offset),
        getCurrentAnchorOffset: () => child.current?.getCurrentAnchorOffset() ?? anchor.current,
        getPages: () => child.current?.getPages() ?? null,
        getState: () => methods.current.getState(),
      }),
      [],
    );

    useEffect(() => {
      alive.current = true;
      return () => {
        alive.current = false;
        intent.current = -1;
        pending.current?.resolve(null);
        pending.current = null;
      };
    }, []);

    // Issue #235 — reference↔note navigation. In the windowed paginated path
    // a footnote reference and its body usually live in DIFFERENT source
    // windows (and pages), so the native fragment hop has no target to scroll
    // to. This delegated handler routes both directions through the ONE
    // passage operation (requestOffset — the same seam as TOC/restore/speech
    // jumps): it loads the required source window, turns to the page, and
    // moves focus to the destination so keyboard and screen-reader readers
    // land ON the note (li tabIndex=-1) or back ON the referring marker.
    // preventDefault keeps the URL free of dead fragment churn; scrolling
    // mode never mounts this surface and keeps the native behavior.
    useEffect(() => {
      const root = articleEl;
      if (!root) return;
      const onClick = (event: MouseEvent) => {
        const anchor = (event.target as HTMLElement | null)?.closest?.(
          "a[href^='#fn-']",
        ) as HTMLAnchorElement | null;
        if (!anchor) return;
        // Issue #57 — the host's excursion routing may redirect a return
        // to the reference actually followed (and records the excursion
        // when a reference is followed).
        const routed = propsRef.current.routeFootnoteLink?.(anchor);
        const href = routed ? `#${routed}` : anchor.getAttribute("href");
        if (!href) return;
        const target = footnoteAnchorOffset(article, href);
        if (target === null) return; // unknown id — let the browser no-op
        event.preventDefault();
        void methods.current.requestOffset(target, "navigation").then((result) => {
          // A superseded request resolves null; only the surviving navigation
          // claims the destination focus.
          if (!result || !alive.current) return;
          // The destination page has committed (requestOffset resolves after
          // the settled page). One rAF lets the commit paint before focus.
          requestAnimationFrame(() => {
            if (!alive.current) return;
            root
              .querySelector<HTMLElement>(`#${CSS.escape(href.slice(1))}`)
              ?.focus({ preventScroll: true });
          });
        });
      };
      root.addEventListener("click", onClick);
      return () => root.removeEventListener("click", onClick);
    }, [article, articleEl]);

    const scope = trustedView?.scope;
    const displayed = scope ? windowFor(windowGlobalStart(article, scope)) : undefined;
    // Issue #238 — the chevron availability ORs the adapter's internal
    // window neighbors with the host's book-level neighbors: at this
    // chapter's true start/end the ordinary Previous/Next affordance stays
    // enabled exactly when a neighboring existing chapter exists. Internal
    // window turns still take priority in turnAsync (a window end is not a
    // chapter end).
    const previous =
      (displayed !== undefined && !sameWindow(displayed, windows[0]!)) ||
      (propsRef.current.hasPreviousWindow ?? false);
    const next =
      (displayed !== undefined && !sameWindow(displayed, windows.at(-1)!)) ||
      (propsRef.current.hasNextWindow ?? false);
    return (
      <>
        <div
          ref={measurementRef}
          className="article-body-measurement"
          lang={article.lang}
          aria-hidden="true"
          inert
        >
          {/* Issue #303 — an oversized scope mounts cooperatively: one
            chunk-render per task, block/row-aligned chunks whose union is
            exactly the scope (each ArticleBody is a fragment — no wrapper
            element — so the fully-mounted tree is identical to the single
            whole-scope projection). Small scopes mount whole, unchanged. */}
          {coldChunks === null ? (
            <ArticleBody
              article={article}
              highlights={NO_HIGHLIGHTS}
              blockWindow={range}
              measurementProjection
            />
          ) : (
            coldChunks
              .slice(0, coldMount.mounted)
              .map((chunk, i) => (
                <ArticleBody
                  key={`cold-chunk-${i}`}
                  article={article}
                  highlights={NO_HIGHLIGHTS}
                  blockWindow={chunk}
                  measurementProjection
                />
              ))
          )}
        </div>
        {trustedView &&
        // A view prepared ahead can arrive before this chapter's figure URLs
        // exist; the pages wait for them (their images must have a source).
        assetsResolved &&
        trustedView.scope?.articleId === article.id &&
        isSameText(trustedView.scope, article) ? (
          <PaginatedSurface
            {...props}
            ref={child}
            trustedView={trustedView}
            preparationDeadline={props.preparationDeadline ?? preparationDeadline}
            initialAnchorOffset={anchor.current}
            hasPreviousWindow={previous}
            hasNextWindow={next}
            onAnchorChange={onAnchorChange}
            onPageSettled={onPageSettled}
            onCapacity={onCapacity}
            planSeam={planSeamCallback}
            onSeam={onSeam}
            onBoundaryTurn={onBoundaryTurn}
          />
        ) : // Issue #205 — measuring: the host's cover (page paper + the
        // delayed loading card) stands in for the page; nothing to draw here.
        null}
      </>
    );
  },
);
