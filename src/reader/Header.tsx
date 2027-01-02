// src/reader/Header.tsx
// The app's persistent chrome (D2-02, READ-04). Slim (~48px) top band across
// every destination, hosting the brand link + the shell destination nav
// (inline-start — D15-01) and the settings gear (inline-end), with the Add
// icon beside it off the Library and the Reader. The wordmark is an <a href="#/"> brand link (Plan 15-02
// / D15-05: brand always points to #/, the All view — same target as the
// cold fallback and BackToLibrary's fallback; one predictable home, no
// view-tracking href).
//
// Issue #212 (CONTEXT.md "Reader bar"): the header carries only the app's
// destinations. While reading, the reading tools — Contents, Highlights and
// notes, read-aloud, the reading-mode toggle and Full page — live in the
// reader bar at the top of the reading view (src/reader/ReaderBar.tsx). The
// gear stays here on the Reader too: Settings has one seat on every surface
// and never moves (the bar shows its own only in Full-page reading, where
// this band has left).
//
// Header geometry (READ-04 / D15-01): the row stays 48px — at ≤639px the
// wordmark visually collapses (the .visually-hidden clip — D15-17) while
// staying keyboard/SR-reachable, and below 800px the destination links move
// behind the Menu disclosure (issue #19; threshold raised by #167). While
// Full-page reading is on the whole band is display:none and its 48px leaves
// every budget (--header-h: 0px).
//
// Mirrors src/a11y/SkipLink.tsx minimal-component discipline (single
// responsibility, verbatim UI-SPEC microcopy, class hook matches CSS).

import { useEffect, useId, useRef, useState } from "react";
import { currentChannel } from "../channel/channel";
import { GearIcon, PlusIcon, MenuIcon } from "../ui/icons";

interface HeaderProps {
  /** Opens Settings (the gear — on every destination, the Reader included). */
  onOpenSettings: () => void;
  settingsOpen: boolean;
  /**
   * Plan 15-02 (D15-01/D15-02): the active destination, derived in App from
   * the view (list → "library", review → "annotations", discover →
   * "discover", article → "reader"; a list opens in place on the library,
   * so it is "library" — issue #246). Drives the shell-nav aria-current
   * discipline (D15-09): the Library link carries aria-current="page" iff
   * destination === "library", the Discover link iff destination ===
   * "discover", the Annotations link iff destination === "annotations"
   * (issue #210 — formerly the Highlights destination), and
   * the brand link NEVER carries it. Phase 18 also renders it as the
   * data-destination styling hook on .app-header (the ≤420px staged Reader
   * collapse). Lists carry NO shell-nav link — the measured 320–810px row
   * budget (READNAV-07) pins the link set; they live on the library page's
   * lists strip (#246). The about pages (issue #161 — privacy, terms,
   * support) carry no shell-nav link either; they are reached from the
   * settings panel's About list.
   */
  destination: "library" | "discover" | "annotations" | "about" | "reader";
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
}

export function Header({
  onOpenSettings,
  settingsOpen,
  destination,
  readTarget,
  openArticleId,
  addOpen,
  onOpenAdd,
}: HeaderProps) {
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
        The inline-end controls share a .header-controls group: the Add icon
        and the gear. The Reader keeps the gear (Settings never moves) but not
        the Add icon; its reading tools live in the reader bar (issue #212).
      */}
      <div className="header-controls">
        {/*
            Issue #84 (decision #70 — Add-to-Library placement): the quiet
            44×44 header Add icon, FIRST in .header-controls. Hidden on
            Library (the h1-row primary button stays Library's ONE Add
            affordance, D16-03). Opens the SAME AddDialog session Library
            opens (App-level state — decision #70). Mirrors the gear-button
            anatomy: .btn-icon geometry, aria-haspopup="dialog" +
            aria-expanded, accent tint only while expanded.
          */}
        {destination !== "library" && destination !== "reader" && (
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
        {/* D15-16: the settings panel is THE global-prefs mechanism,
              reachable on every surface from this one seat. */}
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
