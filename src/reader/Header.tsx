// src/reader/Header.tsx
// The app's persistent chrome (D2-02, READ-04). Slim (~48px) quiet top bar
// across ALL three destinations (Library, Highlights, Reader — D15-02)
// hosting the brand link + the shell destination nav (inline-start —
// D15-01), the article-scoped triggers + reading-mode toggle (inline-start
// of the gear — D4-09/D15-15), and the settings gear (inline-end).
// The wordmark is an <a href="#/"> brand link (Plan 15-02 / D15-05: brand
// always points to #/, the All view — same target as the cold fallback and
// BackToLibrary's fallback; one predictable home, no view-tracking href).
//
// Phase 4 Plan 04-04 (D4-09): Header is now a useSettings() CONSUMER — it
// reads settings.readingMode directly (no prop-drilling through App). The
// toggle's onToggle routes the D4-10 anchor capture: the caller (App) passes
// an onToggleMode that ArticleView intercepts synchronously before the
// render swap so the passage anchor is captured BEFORE the mode change
// commits (Pitfall 7). Header itself stays presentational — it just reads
// the mode for aria-pressed + the glyph and forwards the click.
//
// Quiet-chrome rule (D2-02, READ-04): no accent fill, no toolbar styling, no
// shadow. The gear is `--ink-soft` when closed and `--accent` only when
// [aria-expanded="true"] (UI-SPEC §Color accent-reserved list). The mode
// toggle is `--ink-soft` default and `--accent` ONLY when aria-pressed="true"
// (paginated active) — mirrors the gear's open/closed discipline. Copy is
// verbatim UI-SPEC §Copywriting.
//
// Header geometry (READ-04 / D15-01): adding controls does NOT grow the
// header. The article-scoped triggers + toggle + gear share a
// .header-controls inline-flex group on the inline-end; the brand link +
// shell nav share a .header-start group inline-start. The row stays 48px —
// at ≤639px the wordmark visually collapses (the .visually-hidden clip —
// D15-17) while staying keyboard/SR-reachable, and below 800px the
// destination links move behind the Menu disclosure (issue #19; threshold
// raised by #167 so the full Reader row never overlaps), so the row holds
// only the brand and 44px icon buttons. Issue #195's Full page button
// joins the overflow tools (inline at 640px+, folded on phones), so the
// phone row's budget is unchanged. While Full-page reading is on the whole
// band is display:none and its 48px leaves every budget (--header-h: 0px).
//
// Mirrors src/a11y/SkipLink.tsx minimal-component discipline (single
// responsibility, verbatim UI-SPEC microcopy, class hook matches CSS).

import { useEffect, useId, useRef, useState } from "react";
import { useSettings } from "../settings/SettingsContext";
import { ModeToggle } from "./ModeToggle";
import { CorrectionViewToggle } from "./CorrectionViewToggle";
import { currentChannel } from "../channel/channel";
import {
  GearIcon,
  HighlighterIcon,
  DetailsIcon,
  ContentsIcon,
  PlusIcon,
  MenuIcon,
  MoreIcon,
  ReadAloudIcon,
  FullPageIcon,
} from "../ui/icons";

interface HeaderProps {
  onOpenSettings: () => void;
  settingsOpen: boolean;
  /**
   * D4-09/D4-10: invoked when the reader clicks the mode toggle. The caller
   * (App) wires this to ArticleView's anchor-capturing handler so the
   * passage is preserved across the mode swap. When no article is mounted
   * (fixture list) the caller falls back to a plain SettingsContext.update().
   */
  onToggleMode: () => void;
  /**
   * Phase 5 Plan 05-03 (D5-09): true when an article is mounted so the
   * annotations-trigger appears only on the article view (hidden on the
   * fixture list where there are no highlights).
   */
  articleMounted: boolean;
  /**
   * Phase 5 Plan 05-03 (D5-09): the count of highlights for the current
   * article (resolved + unresolved). Shown as a superscript badge when >0
   * and included in the aria-label.
   */
  annotationCount: number;
  /**
   * Phase 5 Plan 05-03 (D5-09): whether the annotations drawer is open.
   * Drives the trigger's aria-expanded.
   */
  drawerOpen: boolean;
  /**
   * Phase 5 Plan 05-03 (D5-09): invoked when the reader clicks the
   * annotations-trigger. The caller (App) owns the drawer-open state.
   */
  onToggleAnnotations: () => void;
  /** Whether Reading details is open (the details trigger's aria-expanded). */
  detailsOpen: boolean;
  /** The details trigger was clicked; App owns the open state. */
  onToggleDetails: () => void;
  /**
   * Phase 18 Plan 18-02 (D18-02): whether the TOC panel is open. Drives the
   * toc-trigger's aria-expanded (the tags-trigger discipline — but with NO
   * popup-hint attribute: the TOC panel is a non-modal popover, not a
   * dialog, and must never claim dialog semantics; Pitfall 3).
   */
  tocOpen: boolean;
  /**
   * Phase 18 Plan 18-02 (D18-02): invoked when the reader clicks the
   * toc-trigger. The caller (App) owns the TOC open state (the detailsOpen
   * pattern); ArticleView's toggle-event seam routes every close path back
   * through onCloseToc.
   */
  onToggleToc: () => void;
  /**
   * Plan 15-02 (D15-01/D15-02): the active destination, derived in App from
   * the view (list → "library", review → "annotations", discover →
   * "discover", article → "reader", collections/collection →
   * "collections" — issue #242). Drives the shell-nav aria-current
   * discipline (D15-09): the Library link carries aria-current="page" iff
   * destination === "library", the Discover link iff destination ===
   * "discover", the Annotations link iff destination === "annotations"
   * (issue #210 — formerly the Highlights destination), and
   * the brand link NEVER carries it. Phase 18 also renders it as the
   * data-destination styling hook on .app-header (the ≤420px staged Reader
   * collapse). The Collections destination carries NO shell-nav link — the
   * measured 320–810px row budget (READNAV-07) pins the link set; its
   * discoverable entries live on the Library header row (#242).
   */
  destination: "library" | "discover" | "annotations" | "collections" | "reader";
  /**
   * Issue #82 (decision #68) — the resume target for the shell Read
   * destination, derived in App from the ONE LibrarySnapshot through the
   * ONE shared derivation (deriveResumeTargets — the Continue-Reading
   * rail's SAME derivation, first entry). `null` = no unfinished target
   * (nothing ever opened, or everything finished) — the Read link is
   * hidden ENTIRELY (no disabled state, no library fallback). The href is
   * the book-aware pointer: the standalone article, or the book's resume
   * chapter.
   */
  readTarget: { articleId: string } | null;
  /**
   * Issue #82 (decision #68) — the mounted article id (null off the
   * Reader). Drives the Read link's aria-current="page" ONLY while the
   * open article IS the target; opening any other article drops the
   * attribute (the target derivation updates on the article's first
   * progress save).
   */
  openArticleId: string | null;
  /**
   * Issue #84 (decision #70) — whether the Add-to-Library dialog is open.
   * Drives the highlights Add-trigger's aria-expanded (the gear-button
   * expanded discipline).
   */
  addOpen: boolean;
  /**
   * Issue #84 (decision #70) — invoked when the reader clicks the
   * highlights Add-trigger. App owns the ONE AddDialog session (the same
   * instance the Library h1-row button opens); Header stays presentational.
   */
  onOpenAdd: () => void;
  /** Spec #68 / issue #70 — whether the Correction view is up (aria-pressed). */
  correctionViewActive?: boolean;
  /** Issue #70 — enter/leave the Correction view (ArticleView's ONE path). */
  onToggleCorrectionView?: () => void;
  /**
   * The band's Read aloud tool. "hidden" when read-aloud is off or speech is
   * unavailable (the page's own notice speaks then); "idle" / "active"
   * drive aria-pressed. The idle entry used to float over the page; it now
   * sits with the other reading tools, and the transport bar appears only
   * while a session exists.
   */
  readAloudEntry?: "hidden" | "idle" | "active";
  /** Start a read-aloud session when idle; stop it when active. */
  onToggleReadAloud?: () => void;
  /**
   * Issue #195 — enter Full-page reading (ArticleView's ONE path, shared
   * with the F shortcut). The header is hidden while the mode is on, so the
   * button only ever enters; the ✕ over the page, F and Escape leave.
   */
  onToggleFullPage?: () => void;
}

export function Header({
  onOpenSettings,
  settingsOpen,
  onToggleMode,
  articleMounted,
  annotationCount,
  drawerOpen,
  onToggleAnnotations,
  detailsOpen,
  onToggleDetails,
  tocOpen,
  onToggleToc,
  destination,
  readTarget,
  openArticleId,
  addOpen,
  onOpenAdd,
  correctionViewActive = false,
  onToggleCorrectionView,
  readAloudEntry = "hidden",
  onToggleReadAloud,
  onToggleFullPage,
}: HeaderProps) {
  // Header is a useSettings consumer so the toggle's aria-pressed + glyph
  // reflect the LIVE preference without App prop-drilling. App stays unchanged.
  const { settings } = useSettings();
  // Issue #45 — the channel is a property of the host the page was served
  // from (one build serves both channels, ADR 0013), so it never changes
  // during a session.
  const channel = currentChannel();
  // Issue #19 — the narrow-width destination menu. Below 800px (#167) CSS
  // hides the inline links behind the Menu disclosure; at 800px+ the button is
  // display:none and this state is inert (the list always shows inline).
  const [navOpen, setNavOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const navToggleRef = useRef<HTMLButtonElement>(null);
  const navListId = useId();
  useEffect(() => {
    if (!navOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setNavOpen(false);
    };
    // A destination hop from anywhere (Back, the brand link) closes it too.
    const onHashChange = () => setNavOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [navOpen]);
  // The phone band's overflow ("More reading tools"). Below 640px CSS shows
  // the disclosure and folds the less-used tools (tags, read aloud,
  // correction view) into a board-voiced panel under the band, so at most
  // four tool icons share the 48px row. At 640px+ the wrapper is
  // display:contents and this state is inert — the tools sit inline.
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsToggleRef = useRef<HTMLButtonElement>(null);
  const toolsPanelId = useId();
  // Reading details opens FROM the panel and restores focus to its trigger
  // on close, so the panel stays open while the dialog is up.
  const detailsOpenRef = useRef(detailsOpen);
  detailsOpenRef.current = detailsOpen;
  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (detailsOpenRef.current) return;
      if (!toolsRef.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    const onHashChange = () => setToolsOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [toolsOpen]);
  // Entering or leaving the Correction view closes the panel AFTER the view
  // state lands: while the view is up its pressed toggle shows inline in
  // the phone band (the view's only exit besides C), so focus on it
  // survives; leaving folds it again and the route refocuses the
  // disclosure.
  useEffect(() => {
    setToolsOpen(false);
  }, [correctionViewActive]);
  // True only while the overflow is a real disclosure (the toggle renders
  // below 640px); at wider widths the tools are inline and nothing folds.
  const toolsFolded = () => toolsToggleRef.current?.offsetParent != null;
  // A tool that changes the page (read aloud, correction view) closes the
  // panel; focus stays in the band on the disclosure, never on <body>.
  const closeToolsToToggle = () => {
    if (!toolsFolded()) return;
    setToolsOpen(false);
    toolsToggleRef.current?.focus();
  };
  return (
    <header className="app-header" data-destination={destination} data-channel={channel}>
      {/*
        Issue #45, reshaped: the persistent Next channel marker is a brass
        sash across the band's top-left corner. Plain static text (no role,
        no focus stop, no live region, no motion): sighted readers see
        "Next", screen readers hear "Next channel" first, before the brand
        link. Out of flow, so the 48px row is untouched; it never takes
        pointer events, and it paints beneath the band's controls so a focus
        ring always draws over it. Production renders nothing.
      */}
      {channel === "next" && (
        <span className="channel-sash">
          <span className="channel-sash-ribbon">
            Next<span className="visually-hidden"> channel</span>
          </span>
        </span>
      )}
      {/*
        Plan 15-02 (D15-01): the brand link + the shell destination nav share
        ONE .header-start group — the single inline-start child of .app-header
        — so justify-content: space-between keeps the group left and
        .header-controls right with zero change to the 48px row.
      */}
      <div className="header-start">
        {/*
          D15-05: the wordmark is the brand link. href is the FIXED literal
          "#/" (never view-tracking) — activation lands the Unfinished view, the
          same target as the cold fallback and BackToLibrary's fallback.
          Accessible name is the text "Keepbook" — NO aria-label, no
          "home" suffix (D15-10). The brand NEVER carries aria-current
          (D15-09); its semantic role is app-home, distinct from the Library
          destination link even though the href matches. The name shows
          beside the logo everywhere but Reader (quiet chrome there — the
          text is clipped, still the accessible name); on phones it shows
          without the logo, and below 380px it is clipped too.
        */}
        <a className="app-wordmark" href="#/">
          <span className="app-logo" aria-hidden="true" />
          <span className="app-wordmark-text">Keepbook</span>
        </a>
        {/*
          Plan 15-02 (D15-02/D15-08, revised by decision #68): the
          persistent shell destination nav — present and identical on
          Library, Highlights, AND Reader (one shell, one rule). Exactly
          THREE text links (no Add destination — D15-08; no icon-only
          links at any width — D15-17), the third being the data-driven
          Read destination: hidden ENTIRELY when there is no unfinished
          resume target (nothing ever opened, or everything finished —
          never a disabled state), so the link count is two or three per
          render. Plain <a href> links with NO onClick interception:
          activation assigns the hash, pushing a history entry (the
          desired Back semantics for destination navigation — D14-14),
          and modified clicks (middle/cmd/ctrl/shift/alt) fall through to
          native browser behavior. hrefs are fixed literals or the
          validated record id charset (same-origin by construction —
          T-14-04/T-15-04).
          Landmark label "Primary" is distinct from "Library views"
          (view-switcher) and "Book chapters" (chapter nav) so all three
          nav landmarks stay distinguishable in the a11y tree.
        */}
        <nav
          ref={navRef}
          className="shell-nav"
          aria-label="Primary"
          data-open={navOpen ? "true" : "false"}
          onKeyDown={(event) => {
            if (event.key === "Escape" && navOpen) {
              event.stopPropagation();
              setNavOpen(false);
              navToggleRef.current?.focus();
            }
          }}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (navOpen && next && !event.currentTarget.contains(next)) setNavOpen(false);
          }}
        >
          {/*
            Issue #19 — the narrow-width (<800px, #167) destination disclosure.
            A plain disclosure button (aria-expanded + aria-controls, NO
            aria-haspopup): the destinations stay navigation links, never
            ARIA menuitems. CSS shows it only below 800px; there the list
            is hidden until it opens as a board-voiced panel under the
            band. The 48px row is untouched — the panel is positioned out
            of flow.
          */}
          <button
            ref={navToggleRef}
            type="button"
            className="btn btn-icon shell-nav-toggle"
            aria-label="Menu"
            aria-expanded={navOpen}
            aria-controls={navListId}
            onClick={(event) => {
              // macOS WebKit does not focus a clicked <button> (see the
              // annotations trigger) — Escape's focus return needs it.
              event.currentTarget.focus();
              setNavOpen((open) => !open);
            }}
          >
            <MenuIcon />
          </button>
          <ul
            id={navListId}
            className="shell-nav-list"
            onClick={(event) => {
              // Close on activation; never preventDefault — the native href
              // navigates (and modified clicks keep browser behavior).
              if ((event.target as HTMLElement).closest("a")) setNavOpen(false);
            }}
          >
            <li>
              <a href="#/" aria-current={destination === "library" ? "page" : undefined}>
                Library
              </a>
            </li>
            {/*
            Issue #121 — the Feed destination link (formerly Discover). A VISIBLE TEXT link
            (D15-17 — no icon-only links; below 800px the text links sit in
            the Menu disclosure, issue #19), between Library and Notebook
            so the reading destinations keep their order.
          */}
            <li>
              <a href="#/feed" aria-current={destination === "discover" ? "page" : undefined}>
                Feed
              </a>
            </li>
            {/* The Notebook destination (issue #210's Annotations, renamed; the cross-library
              review of highlights AND article notes; the rename of the
              former Highlights destination link). */}
            <li>
              <a
                href="#/notebook"
                aria-current={destination === "annotations" ? "page" : undefined}
              >
                Notebook
              </a>
            </li>
            {/*
            Issue #82 (decision #68 — the third nav item "Read"): visible
            label "Read"; aria-label "Continue reading" ties it to the
            rail's vocabulary. aria-current="page" ONLY while the open
            article IS the target (the shared derivation's first entry —
            the same resume chapter a book target points at); finishing
            rolls the pointer to the next unfinished target or hides the
            link; plain native href pushes history (D14-14 — no
            hasAppHistory involvement).
          */}
            {readTarget && (
              <li>
                <a
                  href={`#/article/${readTarget.articleId}`}
                  aria-label="Continue reading"
                  aria-current={
                    destination === "reader" && openArticleId === readTarget.articleId
                      ? "page"
                      : undefined
                  }
                >
                  Read
                </a>
              </li>
            )}
          </ul>
        </nav>
      </div>
      {/*
        The inline-end controls share a .header-controls group so they sit
        adjacent (toggle inline-start of gear). justify-content:
        space-between on .app-header puts .header-start left + the group
        right; the group's inline-flex keeps the controls touching with a
        calm --space-sm gap.
      */}
      <div className="header-controls">
        {/*
          Issue #84 (decision #70 — Add-to-Library placement): the quiet
          44×44 header Add icon, FIRST in .header-controls so Highlights
          reads [add][gear]. Visible on every destination but two (Notebook,
          Feed, Collections and a collection's own page — where it stays a
          plain Add to Library; the page's own "Add reading" adds to the
          collection) — hidden on Library (the h1-row primary button stays Library's ONE
          Add affordance, D16-03) and on Reader (quiet-chrome; the ≤420px
          staged-collapse arithmetic is untouched — a 6th 44px control
          would move the ≈410px threshold). The shell nav stays exactly
          three text links (D15-08 unrevised — this icon is a control, not
          a destination). Opens the SAME AddDialog session Library opens
          (App-level state — decision #70). Mirrors the gear-button
          anatomy: .btn-icon geometry, aria-haspopup="dialog" +
          aria-expanded, accent tint only while expanded.
        */}
        {destination !== "reader" && destination !== "library" && (
          <button
            type="button"
            className="btn btn-icon add-trigger"
            onClick={onOpenAdd}
            aria-label="Add to Library"
            aria-haspopup="dialog"
            aria-expanded={addOpen}
          >
            <PlusIcon />
          </button>
        )}
        {/*
          Phase 18 Plan 18-02 (D18-02 — the 5th article-scoped trigger): the
          contents trigger, FIRST in the group so Reader reads
          [contents][tags][annotations][mode][gear]. Mirrors the tags-trigger
          anatomy exactly (44×44 quiet geometry, --ink-soft rest, --accent on
          hover and only when open) — but carries NO popup-hint attribute:
          the TOC panel is a non-modal popover, never a dialog (Pitfall 3 —
          the NotePopover VoiceOver blocker history). Gated by the same
          articleMounted condition as the tags trigger (the TOC is
          article-scoped; it never plays peekaboo — headingless articles
          open it too, D18-13).
        */}
        {articleMounted && (
          <button
            type="button"
            className="btn btn-icon toc-trigger"
            onClick={onToggleToc}
            aria-label="Table of contents"
            aria-expanded={tocOpen}
          >
            <ContentsIcon />
          </button>
        )}
        {/*
          Phase 5 Plan 05-03 (D5-09): annotations-trigger button inline-start of
          ModeToggle so the group reads [annotations] [mode] [gear] = [content]
          [view] [settings] — grouped by scope. Mirrors the gear-button geometry
          exactly: 44×44 hit area, transparent bg, --ink-soft default, --accent
          ONLY when [aria-expanded="true"]. Hidden when no article is mounted.
        */}
        {articleMounted && (
          <button
            type="button"
            className="btn btn-icon annotations-trigger"
            onClick={(event) => {
              // macOS WebKit does not move focus to a <button> on click
              // (longstanding Safari platform behavior) — without this
              // fixup the drawer's open-time trigger capture reads
              // document.activeElement as <body>, and every close-time
              // focus restore then lands on <body> instead of here
              // (article-notes e2e, macOS-WebKit-only). Keyboard
              // activation is unaffected: the button already has focus.
              event.currentTarget.focus();
              onToggleAnnotations();
            }}
            aria-label={
              annotationCount > 0
                ? `Highlights and notes, ${new Intl.NumberFormat(navigator.language).format(annotationCount)}`
                : "Highlights and notes"
            }
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
          >
            <HighlighterIcon />
            {annotationCount > 0 && (
              <span className="annotations-trigger-badge" aria-hidden="true">
                {new Intl.NumberFormat(navigator.language).format(annotationCount)}
              </span>
            )}
          </button>
        )}
        {/*
          The less-used reading tools — tags, read aloud, the correction
          view — share one wrapper. At 640px+ it is display:contents and the
          tools sit inline in DOM order. Below 640px (the phone band) they
          fold behind a "More reading tools" disclosure so at most four tool
          icons share the row: a plain disclosure button (aria-expanded +
          aria-controls, the Menu precedent — no ARIA menu roles; the tools
          stay ordinary buttons with their own pressed/expanded state). The
          panel drops under the band, out of flow; Escape returns focus to
          the disclosure, and each tool shows its name beside its icon.
        */}
        {articleMounted && (
          <div
            ref={toolsRef}
            className="header-overflow"
            // The tag popover anchors to its trigger: while it is open the
            // panel stays shown (also across a wide→phone resize).
            data-open={toolsOpen || detailsOpen ? "true" : "false"}
            onKeyDown={(event) => {
              if (event.key === "Escape" && toolsOpen && !detailsOpenRef.current) {
                event.stopPropagation();
                setToolsOpen(false);
                toolsToggleRef.current?.focus();
              }
            }}
            onBlur={(event) => {
              if (!toolsOpen || detailsOpenRef.current) return;
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || event.currentTarget.contains(next)) return;
              // Focus moving into a popover/dialog the panel opened (the tag
              // popover) keeps the panel up for the focus return.
              if (next.closest("[popover], dialog")) return;
              setToolsOpen(false);
            }}
          >
            <button
              ref={toolsToggleRef}
              type="button"
              className="btn btn-icon header-overflow-toggle"
              aria-label="More reading tools"
              aria-expanded={toolsOpen || detailsOpen}
              aria-controls={toolsPanelId}
              onClick={(event) => {
                event.currentTarget.focus();
                setToolsOpen((open) => !open);
              }}
            >
              <MoreIcon />
            </button>
            <div id={toolsPanelId} className="header-overflow-panel">
              {/*
                Reading details (CONTEXT.md) — first of the overflow tools,
                in the place the tag trigger held: the article's tags and
                display details in one modal dialog (ArticleView mounts
                it). 44×44 quiet geometry, --accent only while open.
              */}
              {articleMounted && (
                <button
                  type="button"
                  className="btn btn-icon details-trigger"
                  onClick={(event) => {
                    // The dialog restores focus to the button it captured on
                    // open; WebKit does not focus a clicked button, and inside
                    // the phone overflow panel <body> is no place to return to.
                    event.currentTarget.focus();
                    onToggleDetails();
                  }}
                  aria-label="Reading details"
                  aria-haspopup="dialog"
                  aria-expanded={detailsOpen}
                >
                  <DetailsIcon />
                </button>
              )}
              {/*
                The Read aloud tool (formerly a free-floating button over
                the page, which covered prose in scrolling mode and spent
                the bottom band in paginated mode). Pressed while a session
                exists; pressing again stops it. The transport — pause,
                seek, skips, voice, speed — appears at the bottom only
                while a session runs, and reserves its own band.
              */}
              {readAloudEntry !== "hidden" && onToggleReadAloud && (
                <button
                  type="button"
                  className="btn btn-icon readaloud-trigger"
                  aria-label="Read aloud"
                  aria-pressed={readAloudEntry === "active"}
                  onClick={() => {
                    // No focus call: starting speech never moves focus (the
                    // read-aloud no-focus-movement rule).
                    onToggleReadAloud();
                    closeToolsToToggle();
                  }}
                >
                  <ReadAloudIcon />
                </button>
              )}
              {/*
                Spec #68 / issue #70: the Correction view toggle sits
                inline-start of the reading-mode toggle. While the view is
                up the mode toggle is disabled: the view is not a reading
                mode, and leaving returns to the mode the reader came from.
              */}
              {/* Opt-in (Settings → Reading → Corrections); always shown
                  while the view is up, so the way out stays visible when
                  the reader came in by the C shortcut. */}
              {onToggleCorrectionView &&
                ((settings.showCorrectionButton ?? false) || correctionViewActive) && (
                  <CorrectionViewToggle
                    active={correctionViewActive}
                    onToggle={onToggleCorrectionView}
                  />
                )}
              {/*
                Issue #195 — Full page (CONTEXT.md "Full-page reading"):
                the header leaves and the page fills the screen. Last of
                the overflow tools: inline at 640px+, folded on phones so
                the phone row's four-icon budget holds. A plain button —
                the band is gone while the mode is on, so it only enters.
              */}
              {onToggleFullPage && (
                <button
                  type="button"
                  className="btn btn-icon full-page-toggle"
                  aria-label="Full page"
                  aria-keyshortcuts="F"
                  title="Full page: hide the header and fill the screen (F)"
                  onClick={() => {
                    closeToolsToToggle();
                    onToggleFullPage();
                  }}
                >
                  <FullPageIcon />
                </button>
              )}
            </div>
          </div>
        )}
        {/*
          Plan 15-02 (D15-15): ModeToggle joins the tags/annotations triggers
          behind the articleMounted gate — "pages vs scrolling" only means
          something with an article mounted. The Reader header reads
          [contents][tags][annotations][mode][gear]; Library/Highlights read shell nav
          + gear only. The gear below stays UNGATED (D15-16: the settings
          panel is THE global-prefs mechanism, reachable on every surface).
          Article-scoped triggers stay in the shell header, NOT content
          headers (D15-18).
        */}
        {/*
          Spec #68 / issue #70: the Correction view toggle sits inline-start
          of the reading-mode toggle — the Reader reads
          [contents][tags][annotations][correction][mode][gear]. While the
          view is up the mode toggle is disabled: the view is not a reading
          mode, and leaving returns to the mode the reader came from.
        */}
        {articleMounted && (
          <ModeToggle
            mode={settings.readingMode}
            onToggle={onToggleMode}
            disabled={correctionViewActive}
          />
        )}
        <button
          type="button"
          className="btn btn-icon gear-button"
          onClick={onOpenSettings}
          aria-label="Reading settings"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
        >
          <GearIcon />
        </button>
      </div>
    </header>
  );
}
