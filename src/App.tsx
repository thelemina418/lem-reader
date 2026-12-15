// src/App.tsx
// Hash-based three-view router (A2 recommendation, no router library —
// STACK.md "no premature abstractions"). Subscribes to `hashchange` and swaps
// between the LibraryView (default, Plan 08-03), ArticleView
// (#/article/<id>[/h/<highlightId>]), and ReviewView (#/annotations,
// Plan 10-02; renamed from #/review in Plan 15-01 and from #/highlights in
// issue #210 — both remain legacy aliases).
// The SkipLink is the first focusable element in DOM order
// (UI-SPEC §Interaction 1).
//
// Phase 2 (D2-01/D2-02): wraps the tree in <SettingsProvider> and mounts the
// persistent <Header> above the view swap (header sits above <main> on BOTH
// views). Settings is a PANEL (D2-01), NOT a route — the router stays two-view
// and the Gap 3 fragment guard (`!hash.startsWith("#/")`) is unchanged.
//
// Phase 2 Plan 02-02 (STATE-05 recovery surfaces): reads `storageState` from
// useSettings() and routes it to the right non-blocking surface:
//   - "unavailable" → <StorageBanner> (dismissible, non-modal; reading
//                       continues with in-memory defaults — D2-13)
//   - "corrupt" |
//     "unupgradeable" → <WipeConfirm> (focus-trapped; db.delete() runs ONLY
//                       in its destructive onClick — Pitfall 8; never auto)
// Both mount inside the provider so they read the live storageState. Neither
// blocks reading (article rendering is independent of Dexie — D2-13).
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArticleView } from "./routes/ArticleView";
// Issue #101 — the shell's library consumption is deferred (the snapshot
// graph AND its pure derivation folds load post-fonts/post-idle; see
// useDeferredLibrarySnapshot). What the shell DOES import statically is
// bytes: the deferred hook itself and the zero-dependency invalidation bus
// for the add-followup broadcast.
import { useDeferredLibrarySnapshot } from "./ingestion/library/useDeferredLibrarySnapshot";
import { invalidateLibrarySnapshot } from "./ingestion/library/librarySnapshotBus";
// Type-only (erased — no fetch): the tag-stats shape for the memo below.
import type { TagStat } from "./ingestion/library/tagStats";
import type { CollectionImportDestination } from "./routes/collections/importIntoCollection";
import type { ReviewDetailsRequest } from "./ingestion/AddDialog";
import type { CanonicalArticle } from "./content/types";
// Already in the entry chunk through ArticleView — static costs nothing.
import { ReadingDetailsDialog } from "./ingestion/library/ReadingDetailsDialog";
import { dexieLibrarySource } from "./ingestion/LibrarySource";

const LibraryView = lazy(() =>
  import("./ingestion/library/LibraryView").then((m) => ({ default: m.LibraryView })),
);
const ReviewView = lazy(() =>
  import("./routes/review/ReviewView").then((m) => ({ default: m.ReviewView })),
);
// Issue #121 — the Feed destination (#/feed, formerly Discover): the feed-subscription
// surface, lazy like every other route view (the cold-path discipline).
const DiscoverView = lazy(() =>
  import("./routes/discover/DiscoverView").then((m) => ({ default: m.DiscoverView })),
);
// Issue #242 — the Collections destinations (#/collections list +
// #/collections/<id> detail): the non-owning ordered groupings of whole
// readings, lazy like every other route view.
const CollectionsView = lazy(() =>
  import("./routes/collections/CollectionsView").then((m) => ({ default: m.CollectionsView })),
);
const CollectionDetailView = lazy(() =>
  import("./routes/collections/CollectionDetailView").then((m) => ({
    default: m.CollectionDetailView,
  })),
);
// Issue #207 — the book page (#/book/<id>), lazy like every other route view.
const BookView = lazy(() => import("./routes/BookView").then((m) => ({ default: m.BookView })));
const AddDialog = lazy(() =>
  import("./ingestion/AddDialog").then((m) => ({ default: m.AddDialog })),
);
import { SkipLink } from "./a11y/SkipLink";
import { Header } from "./reader/Header";
// Issue #101 follow-up: the panel STAYS statically mounted (settings is a
// core control surface — the perf harness's warm trigger drives its size
// slider, and a first-open chunk fetch would stall the panel on slow
// networks). Its heavy PORTABILITY import graph moves to action-time
// dynamic imports inside SettingsPanel instead (see the D-08 comment there).
import { SettingsPanel } from "./reader/SettingsPanel";
import {
  SettingsLauncherContext,
  type OpenSettings,
  type SettingsFocusTarget,
  type SettingsLaunch,
} from "./reader/settingsLaunch";
import { StorageBanner } from "./reader/StorageBanner";
import { WipeConfirm } from "./reader/WipeConfirm";
import { SettingsProvider, useSettings } from "./settings/SettingsContext";
import { canonicalLegacyHash } from "./routes/legacyHash";

// Plan 10-02 (D10-01/D10-03) — the View union gains the review alternative
// and the article alternative gains the optional /h/<highlightId> deep-link
// capture (consumed by ArticleView in Plan 10-03; parseHash captures it now
// so the grammar is locked + unit-tested).
//
// Plan 14-02 (D14-12) — the list alternative gains the reading-state view
// segment (All / Unread / In progress / Finished are REAL hash routes).
// Exported alongside the View/parseHash surface below (same grammar
// surface, declared at its definition site).
// Unfinished (CONTEXT.md) is the landing view at #/: unread and in progress
// together. All moved to #/all.
export type LibraryViewName = "unfinished" | "unread" | "in-progress" | "finished" | "all";

type View =
  | { name: "list"; view: LibraryViewName }
  | {
      name: "article";
      id: string;
      jumpHighlightId?: string;
      chapterScope?: string;
      collectionId?: string;
      entryId?: string;
    }
  // Issue #247 — the collection-context capture: WHICH collection entry the
  // open serves (the /col/<collectionId>/<entryId> suffix, alone or after a
  // /c/<scope> assignment). Navigation context only — the reader re-derives
  // orientation and the Next-reading target from the CURRENT row.
  // Plan 15-01 (D15-06, OQ3 resolution) — the INTERNAL grammar name stays
  // "review" so every view.name === "review" site stays byte-stable; the
  // user-facing destination name rides the route + h1 + title. Issue #210 —
  // the destination renamed AGAIN, to "Annotations" (the surface now reviews
  // BOTH annotation kinds): canonical route #/annotations, h1, title; the
  // former canonical #/highlights AND the original #/review are legacy
  // aliases (normalized to the canonical URL via replaceState — the D15-07
  // discipline, applied once more).
  //
  // Issue #76 (decision #72) — the review route carries ONE URL-borne
  // scope: `#/annotations?article=<id>` (formerly #/highlights?article=).
  // The id is an opaque lookup key (validated-record charset upstream;
  // consumed only as a Map.get / Array.find key in ReviewView — never
  // markup, never property access). Every other review control (type,
  // search, tag, confidence, sort) stays component state — deliberately
  // NOT URL state.
  | {
      name: "review";
      articleId?: string;
    }
  // Issue #121 — the Discover destination: the closed-literal #/discover
  // route (no query grammar — a subscription is not URL-scoped state).
  | { name: "discover" }
  // Issue #242 — the Collections destinations: the closed-literal
  // #/collections list + the #/collections/<id> detail (the id is the
  // validated-record charset — an opaque lookup key consumed only as a
  // Dexie get, never markup, never property access; the T-10-02a
  // discipline).
  | { name: "collections" }
  | { name: "collection"; id: string }
  // Issue #207 — the book page (CONTEXT.md "Book page"): #/book/<id>, the id
  // in the validated-record charset, consumed only as a lookup key.
  | { name: "book"; id: string };

function parseHash(): View {
  // Grammar order matters (10-RESEARCH Pattern 1): the /h/ suffix form
  // matches FIRST, then the Notebook route and its legacy aliases
  // (#/annotations, #/highlights, #/review — canonicalLegacyHash rewrites
  // the URL in the onHash normalization), then the
  // view-segment literal allowlist, then the byte-stable list fallback. The
  // highlightId capture is [^/]+ — deliberately wider than the article-id
  // charset because highlight ids arrive from imported bundles
  // (foreign-controlled strings, T-10-02a). The value is used ONLY as a
  // lookup key (Array.find / getElementById in Plan 10-03) — never
  // innerHTML, never dynamic property access.
  const m = /^#\/article\/([a-z0-9-]+)(?:\/h\/([^/]+))?$/.exec(window.location.hash);
  if (m) {
    return { name: "article", id: m[1] as string, jumpHighlightId: m[2] };
  }
  // Issue #244 — the /c/<scope> chapter-assignment form matches SECOND
  // (the /h/ deep-link keeps priority; the two suffixes never combine).
  // The scope is the literal "chapter" (a whole-article EPUB book chapter)
  // or a work structure's chapter destination id (`ch-<block>.<b|g>` — the
  // validated-record charset, dots and digits included). It is consumed
  // ONLY as a route param passed to ArticleView's assignment resolution
  // (resolveChapterAssignment validates it against the live structure) —
  // never markup, never dynamic property access (the T-10-02a discipline).
  const c = /^#\/article\/([a-z0-9-]+)\/c\/([a-z0-9.-]+)$/.exec(window.location.hash);
  if (c) {
    return { name: "article", id: c[1] as string, chapterScope: c[2] };
  }
  // Issue #247 — the /col/<collectionId>/<entryId> collection-context
  // suffix, in its TWO forms (the combined chapter-assignment form FIRST —
  // the longer match wins, the detail-grammar-first precedent). The reader's
  // open carries WHICH collection entry it serves: the stable entry id
  // anchors the orientation line and the explicit Next-reading derivation,
  // re-derived against the CURRENT collection row on every snapshot change
  // (ADR 0011 — navigation context, never a second saved position). Both ids
  // are validated-record charsets consumed only as lookup keys (a Dexie get
  // and an Array.find) — never markup, never dynamic property access (the
  // T-10-02a discipline).
  const cCol = /^#\/article\/([a-z0-9-]+)\/c\/([a-z0-9.-]+)\/col\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(
    window.location.hash,
  );
  if (cCol) {
    return {
      name: "article",
      id: cCol[1] as string,
      chapterScope: cCol[2],
      collectionId: cCol[3],
      entryId: cCol[4],
    };
  }
  const col = /^#\/article\/([a-z0-9-]+)\/col\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(
    window.location.hash,
  );
  if (col) {
    return {
      name: "article",
      id: col[1] as string,
      collectionId: col[2],
      entryId: col[3],
    };
  }
  // Closed literal allowlist (T-15-01): the route is compared === against
  // a constant — no route value is ever interpolated into the DOM or URLs.
  // Issue #76 — the review route gains an optional `?article=<id>` query
  // (#/path?k=v grammar). Only the `article` key is read (URLSearchParams,
  // no eval-shaped use); missing or empty → the unscoped review view, so
  // `#/annotations?foo=bar` degrades to plain #/annotations. The legacy
  // alias checks accept the same query grammar (a scoped legacy URL must
  // not lose its scope across the normalization).
  // The reader-menu consolidation — the destination is the Notebook:
  // canonical #/notebook; the issue #210 canonical #/annotations, the
  // D15-06 #/highlights and the original #/review are legacy aliases that
  // canonicalLegacyHash rewrites (replaceState) to #/notebook, query kept.
  const reviewMatch = /^#\/(notebook|annotations|highlights|review)(?:\?(.*))?$/.exec(
    window.location.hash,
  );
  if (reviewMatch) {
    const params = new URLSearchParams(reviewMatch[2] ?? "");
    const article = params.get("article");
    return {
      name: "review",
      articleId: article !== null && article !== "" ? article : undefined,
    };
  }
  // Issue #121 — the Feed destination (formerly Discover): closed literals
  // in the allowlist (no value is ever interpolated — the T-15-01
  // discipline). #/discover is a legacy alias canonicalLegacyHash rewrites.
  if (window.location.hash === "#/feed" || window.location.hash === "#/discover") {
    return { name: "discover" };
  }
  // Issue #242 — the Collections destinations (the T-15-01 closed-literal
  // discipline; the detail grammar FIRST — the longer match wins, the
  // /h/ suffix precedent). The id charset matches the validated-record
  // grammar (a uuid is [a-z0-9-]+); anything else falls through to the
  // list fallback via the final default.
  const collectionMatch = /^#\/collections\/([a-z0-9-]+)$/.exec(window.location.hash);
  if (collectionMatch) {
    return { name: "collection", id: collectionMatch[1] as string };
  }
  if (window.location.hash === "#/collections") {
    return { name: "collections" };
  }
  // Issue #207 — the book page (the T-15-01 closed grammar: the id charset
  // is the validated-record grammar; anything else falls through to the
  // list fallback).
  const bookMatch = /^#\/book\/([a-z0-9-]+)$/.exec(window.location.hash);
  if (bookMatch) {
    return { name: "book", id: bookMatch[1] as string };
  }
  // Plan 14-02 (D14-12/D14-16) — view segments: a CLOSED literal allowlist
  // (each hash is compared === against one of the four view constants;
  // values are never interpolated into the DOM or URLs — the T-10-02c
  // discipline). Unknown "#/" segments fall back to All, mirroring the
  // existing unknown-route → list discipline; no new error surface.
  if (window.location.hash === "#/unread") {
    return { name: "list", view: "unread" };
  }
  if (window.location.hash === "#/in-progress") {
    return { name: "list", view: "in-progress" };
  }
  if (window.location.hash === "#/finished") {
    return { name: "list", view: "finished" };
  }
  if (window.location.hash === "#/all") {
    return { name: "list", view: "all" };
  }
  return { name: "list", view: "unfinished" };
}

// Plan 14-02 (D14-13) — the four view-route hrefs, as template constants.
// replaceState is called ONLY with these (same-origin by construction —
// T-14-04: history.replaceState throws on cross-origin URLs, and a constant
// table can never carry one).
const VIEW_HREFS: Record<LibraryViewName, string> = {
  unfinished: "#/",
  unread: "#/unread",
  "in-progress": "#/in-progress",
  finished: "#/finished",
  all: "#/all",
};

/**
 * The D4-10 mode-toggle bridge. ArticleView registers its anchor-capturing
 * handler here on mount (so the passage is preserved across the mode swap);
 * on unmount the ref clears and the toggle falls back to a plain preference
 * flip (no article = no anchor to preserve). Held by AppInner (inside the
 * SettingsProvider) and threaded to BOTH Header (reader) and ArticleView
 * (writer). App itself lives outside the provider, so the bridge is created
 * in AppInner where useSettings() is reachable for the fallback path.
 */
type ModeToggleHandler = () => void;

/**
 * Reads `storageState` from the provider and renders the STATE-05 recovery
 * surfaces. Lives inside <SettingsProvider> so it can call useSettings().
 * Kept as its own component so App's top-level render tree stays readable.
 */
function StorageRecoverySurfaces() {
  const { storageState, resetLocalData } = useSettings();
  // Session-scoped "reader dismissed the banner" flag. Resets on reload
  // (which is the intended lifecycle — D2-13 the banner reappears next
  // session if storage is still unavailable).
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // WipeConfirm open state — driven by storageState, but reset to closed
  // after either button so the reader can dismiss and keep reading.
  const [wipeOpen, setWipeOpen] = useState(false);

  useEffect(() => {
    // Drive the WipeConfirm open state from storageState. Once dismissed
    // (cancel or reset), it stays closed until storageState transitions
    // back to a destructive reason.
    setWipeOpen(storageState === "corrupt" || storageState === "unupgradeable");
    // Re-show the banner if storageState transitions back to unavailable
    // after a dismiss (e.g. a save fails after the reader dismissed).
    if (storageState === "unavailable") {
      setBannerDismissed((prev) => prev); // no-op; stays dismissed this session
    }
  }, [storageState]);

  // Reset banner dismissal if storageState returns to "ok" so a future
  // unavailable state shows the banner again next session.
  useEffect(() => {
    if (storageState === "ok") setBannerDismissed(false);
  }, [storageState]);

  const showBanner = storageState === "unavailable" && !bannerDismissed;

  return (
    <>
      {showBanner ? <StorageBanner onDismiss={() => setBannerDismissed(true)} /> : null}
      <WipeConfirm
        open={wipeOpen}
        onReset={async () => {
          // db.delete() already ran inside WipeConfirm's destructive
          // handler (Pitfall 8 — the ONLY call site). Reset in-memory
          // state to defaults here.
          await resetLocalData();
          setWipeOpen(false);
        }}
        onCancel={() => {
          // D2-13: the reader keeps reading with in-memory defaults; the
          // banner is NOT shown (the reader is past the prompt). If
          // storageState stays "corrupt"/"unupgradeable", reopening the
          // article (or a reload) will re-surface the prompt.
          setWipeOpen(false);
        }}
      />
    </>
  );
}

/**
 * AppInner lives inside <SettingsProvider> so it can read useSettings() for
 * the mode-toggle fallback (when no article is mounted, the toggle flips the
 * preference directly). When ArticleView IS mounted it registers its anchor-
 * capturing handler on modeToggleHandlerRef, and the fallback is bypassed.
 */
function AppInner() {
  const observedHashRef = useRef(window.location.hash);
  const [view, setView] = useState<View>(() => parseHash());
  // Settings panel open state is app-shell concern (D2-01) — the gear's
  // aria-expanded and the dialog's open prop both read from this. Lifted here
  // so Header (the trigger) and SettingsPanel (the dialog) share one source.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Issue #46 — the Legacy-domain notice opens Settings focused on "Export
  // library bundle"; every other trigger opens it at the first control.
  // Issue #198 — every non-gear trigger reaches Settings through the ONE
  // launch seam (settingsLaunch.ts): a focus target plus an optional
  // one-time callback that runs when THIS session closes.
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocusTarget | undefined>(undefined);
  const settingsClosedRef = useRef<NonNullable<SettingsLaunch["onClosed"]> | null>(null);
  const openSettings = useCallback<OpenSettings>((launch) => {
    setSettingsFocus(launch?.focus);
    settingsClosedRef.current = launch?.onClosed ?? null;
    setSettingsOpen(true);
  }, []);
  // Phase 5 Plan 05-03 (D5-09): annotations drawer open state — same lifting
  // pattern as settingsOpen. Header (the trigger) and ArticleView (which mounts
  // the drawer + handles navigate-back close) share one source of truth.
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Reading details open state (the drawerOpen pattern), lifted so Header
  // (the details trigger) and ArticleView (which mounts the dialog) share
  // one source of truth; Save, Cancel, and Esc route back through
  // onCloseDetails.
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Phase 18 Plan 18-02 (D18-02 — the detailsOpen pattern): TOC panel open
  // state, lifted so Header (the toc-trigger) and ArticleView (which mounts
  // the TocPanel + owns the controlled popover seam) share one source of
  // truth. Every close path — trigger toggle, manual Esc, entry activation,
  // narrow-sheet outside pointerdown, view swap — routes through the panel's
  // ONE toggle-event seam → onCloseToc, so App state never desyncs from the
  // top layer (rule 18: the panel never persists across destinations).
  const [tocOpen, setTocOpen] = useState(false);
  // Phase 5 Plan 05-03: annotation count for the header badge. ArticleView
  // pushes the resolved-highlight count up via onAnnotationCountChange so the
  // Header badge stays in sync without Header needing to consume the provider.
  const [annotationCount, setAnnotationCount] = useState(0);
  const { settings, update } = useSettings();
  // Issue #198 — run a launch's one-time onClosed after Settings closes, with
  // the settings as the reader left them. Deferred one task: the slot
  // editor settles an in-flight color draft when it unmounts in this same
  // commit, and that write must be part of what the callback reads.
  const latestSettingsRef = useRef(settings);
  useEffect(() => {
    latestSettingsRef.current = settings;
  }, [settings]);
  useEffect(() => {
    const run = settingsClosedRef.current;
    if (settingsOpen || run === null) return;
    settingsClosedRef.current = null;
    window.setTimeout(() => run(latestSettingsRef.current), 0);
  }, [settingsOpen]);
  // D4-10 bridge — ArticleView registers its handler here; null on the list.
  const modeToggleHandlerRef = useRef<ModeToggleHandler | null>(null);
  // Spec #68 / issue #70 — the Correction view bridge (same pattern): the
  // mounted ArticleView registers its enter/leave handler and reports the
  // view state for the header toggle.
  const correctionToggleHandlerRef = useRef<(() => void) | null>(null);
  const [correctionViewActive, setCorrectionViewActive] = useState(false);
  // The band's Read aloud tool bridge (same pattern): the mounted
  // ArticleView registers start-or-stop and reports the entry state.
  const readAloudToggleHandlerRef = useRef<(() => void) | null>(null);
  const [readAloudEntry, setReadAloudEntry] = useState<"hidden" | "idle" | "active">("hidden");
  // Issue #195 — the Full-page reading bridge (same pattern): the mounted
  // ArticleView registers enter/leave for the header's Full page button.
  // The state itself lives in the reader (it is never remembered), and the
  // header hides through CSS on the root attribute the reader sets.
  const fullPageToggleHandlerRef = useRef<(() => void) | null>(null);
  // Plan 13-04 (D13-15 / Pitfall 7): in-app navigation flag. Flips true on
  // the FIRST in-app hashchange AFTER initial mount and never flips back.
  // The initial load fires no hashchange — so a fresh deep-link tab AND a
  // reload mid-article both keep the flag false (a reload has browser
  // history, but back() would exit to the prior site, not an app route;
  // flag-from-mount-start is the robust shape). Threaded to ArticleView and
  // ReviewView so their BackToLibrary affordance picks history.back() only
  // when a prior in-app entry provably exists, else the "#/" fallback.
  const [hasAppHistory, setHasAppHistory] = useState(false);
  // Issue #84 (decision #70) — the Add-to-Library dialog's open state is
  // APP-LEVEL (the settingsOpen pattern): the dialog is ONE session shared
  // by both triggers — the header Add icon on Highlights (decision #70's
  // placement) and the Library h1-row primary button (D16-03, unchanged).
  // The dialog mounts once at the app shell so the session survives the
  // destination it was opened from, exactly like the settings panel.
  const [addOpen, setAddOpen] = useState(false);
  // Issue #112 — once the AddDialog chunk has loaded (the FIRST open),
  // the dialog STAYS MOUNTED and the open prop mirrors addOpen (the
  // SettingsPanel mount shape). Unmounting on close would skip the
  // dialog's own [open]-effect close path (dlg.close() → the close
  // listener → focus restore to the trigger), stranding keyboard focus
  // on <body> after EVERY dismissal — Close, Esc, scrim, and Open
  // article alike. The lazy chunk still loads on first open only
  // (issue #101's cold-path saving is preserved: while addDialogReady is
  // false, nothing mounts).
  const [addDialogReady, setAddDialogReady] = useState(false);
  // ONE stable open handler for BOTH triggers (the header icon and the
  // Library h1-row button share the identity, issue #84 review).
  // Issue #163 — reopening the dialog also retires a stale quiet-save
  // confirmation (a fresh add session must not show last session's
  // "Saved to your library." behind the refusal copy).
  const [addSavedNotice, setAddSavedNotice] = useState<string | null>(null);
  // Issue #15 — the collection an open session imports into (set by the
  // collection page's "Import into collection"; null for the ordinary
  // library add from either Add trigger). The SAME dialog serves both.
  const [addDestination, setAddDestination] = useState<CollectionImportDestination | null>(null);
  const openAddSession = useCallback((destination: CollectionImportDestination | null) => {
    setAddDialogReady(true);
    setAddSavedNotice(null);
    setAddDestination(destination);
    setAddOpen(true);
  }, []);
  const openAdd = useCallback(() => openAddSession(null), [openAddSession]);
  // Issue #163 — the unchecked-success landing: the dialog hands the
  // confirmation copy here, the library's status region announces it (a
  // live region inside the closing dialog could not), and — when the
  // save was launched from another destination — the shell returns to
  // the library (the AC's "returns to the library"; the hash write is
  // the same in-app navigation every row link uses, so hasAppHistory and
  // the library's session-restore seam behave exactly as on any other
  // library arrival).
  const handleQuietSave = useCallback(
    (notice: string) => {
      setAddSavedNotice(notice);
      if (view.name !== "list") window.location.hash = "#/";
    },
    [view],
  );
  // "Review details after adding" — Reading details on the article the
  // Add dialog just saved, then the landing the dialog handed over (open
  // the article, or the quiet confirmation). The dialog stays mounted once
  // used (the issue #112 discipline: its own close path restores focus).
  const [reviewDetails, setReviewDetails] = useState<{
    request: ReviewDetailsRequest;
    article: CanonicalArticle;
  } | null>(null);
  const [reviewDetailsReady, setReviewDetailsReady] = useState(false);
  const landAfterAdd = useCallback(
    (request: ReviewDetailsRequest) => {
      if (request.openAfter) {
        window.location.hash = `#/article/${request.articleId}`;
      } else if (request.notice !== null) {
        handleQuietSave(request.notice);
      }
    },
    [handleQuietSave],
  );
  const handleReviewDetails = useCallback(
    (request: ReviewDetailsRequest) => {
      void dexieLibrarySource.open(request.articleId).then(
        (article) => {
          if (article === null) {
            landAfterAdd(request);
            return;
          }
          setReviewDetailsReady(true);
          setReviewDetails({ request, article });
        },
        () => landAfterAdd(request),
      );
    },
    [landAfterAdd],
  );
  const finishReviewDetails = () => {
    const current = reviewDetails;
    setReviewDetails(null);
    if (current !== null) landAfterAdd(current.request);
  };

  useEffect(() => {
    // Plan 15-03 (D15-11..14 / Pitfall 3) — the app owns scroll on Back.
    // Without this, the browser's native history scroll restore races the
    // library's ready-gated scrollTo (Chromium would snap Back to the
    // pre-departure offset before/equally with our restore), and the two
    // scroll actors can never agree. Set once, early. Conscious trade:
    // a RELOAD loses the browser's own scroll restore — accepted per
    // D15-12/D14-17 (the view restores from the URL; session scroll does
    // not survive reload by decision).
    history.scrollRestoration = "manual";
    // Gap 3 / UAT test 10: only hashes prefixed with "#/" are app routes.
    // Bare fragment anchors are native in-page scroll targets and must NOT
    // swap the view — otherwise the scroll target element (e.g. the footnote
    // body) is unmounted before the browser can scroll to it, dumping the
    // reader back to the fixture list. Fragment namespaces relying on native
    // scrolling: #fn-N (footnote body), #fn-ref-N (reference back-link
    // target), and #main (the SkipLink target). parseHash still maps an
    // unrecognized "#/" deep link to the list; this guard only short-circuits
    // fragment-only hashes before they reach setView.
    const onHash = () => {
      const hash = window.location.hash;
      observedHashRef.current = hash;
      if (hash !== "" && !hash.startsWith("#/")) return;
      // Only ROUTED (in-app) hashes count as in-app navigation — a
      // fragment-only hop (e.g. #fn-1) returns above and must not fake
      // in-app history for the BackToLibrary guard.
      setHasAppHistory(true);
      // Plan 15-01 (D15-07) — legacy-route normalization, mirroring
      // switchLibraryView EXACTLY: replaceState with the canonical href
      // (same-origin by construction — T-14-04), then the DIRECT
      // setView(parseHash()) update. replaceState fires NO hashchange, so
      // the direct setView is load-bearing — without it the URL and the
      // DOM desync. NEVER location.hash assignment (a second hashchange —
      // double processing) and NEVER pushState (an extra history entry
      // corrupts the D14-14 Back-count semantics). Issue #210 — the
      // aliases are #/highlights AND #/review; any query survives.
      const canonical = canonicalLegacyHash(window.location.hash);
      if (canonical !== null) history.replaceState(null, "", canonical);
      setView(parseHash());
    };
    window.addEventListener("hashchange", onHash);
    // A same-document navigation can arrive between the initial render and
    // this passive subscription (notably just after reload in WebKit). Its
    // hashchange is already gone: reconcile once rather than strand the DOM
    // on the initial route. Cold deep links still have no in-app history.
    if (observedHashRef.current !== window.location.hash) onHash();
    // Plan 15-01 (D15-07) — cold-load normalization: a fresh load (or
    // reload) on a legacy literal rewrites the URL once at mount. The
    // view state from the useState initializer above is already correct
    // (parseHash maps both aliases to the review view); only the URL needs
    // the canonical form. replaceState, for the same reasons as onHash.
    const canonical = canonicalLegacyHash(window.location.hash);
    if (canonical !== null) history.replaceState(null, "", canonical);
    // Normalizing a cold legacy alias is not another navigation when
    // StrictMode reconnects this effect.
    observedHashRef.current = window.location.hash;
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Phase 5 Plan 05-03: reset the annotations drawer + count when the view
  // swaps (back to list or article change) so stale state doesn't carry over.
  // Reading details resets the same way (an open dialog carried across an
  // article swap would edit the wrong article).
  // Plan 18-02: the TOC panel resets the same way — rule 18's view-change
  // close routes through ArticleView's seam (hidePopover → toggle event →
  // onCloseToc), so this reset IS the seam path, never a second one.
  // Issue #163: a quiet-save confirmation retires when the reader leaves
  // the Library destination (in-library view switches are
  // state-within-destination and keep it — the confirmation stays while
  // they browse the list it names).
  useEffect(() => {
    setDrawerOpen(false);
    setAnnotationCount(0);
    setDetailsOpen(false);
    setTocOpen(false);
    if (view.name !== "list") setAddSavedNotice(null);
  }, [view]);

  // D4-09/D4-10: when ArticleView has registered an anchor-capturing handler,
  // route the toggle through it (passage preserved across the mode swap). On
  // the fixture list (no article) fall back to a plain preference flip.
  const handleToggleMode = () => {
    if (modeToggleHandlerRef.current) {
      modeToggleHandlerRef.current();
    } else {
      update({
        readingMode: settings.readingMode === "paginated" ? "scrolling" : "paginated",
      });
    }
  };

  // Plan 14-02 (D14-13 / 14-RESEARCH Pitfall 2) — view switches are
  // state-within-destination: history.replaceState + a DIRECT router
  // update. replaceState fires NO hashchange and NO popstate, so the
  // direct setView(parseHash()) call is load-bearing — without it the URL
  // and the DOM desync (THE failure mode). A same-view click is a calm
  // no-op. Deliberately does NOT touch setHasAppHistory (Pitfall 4): a
  // view switch is not destination navigation, and hasAppHistory is not
  // flipped by design — BackToLibrary's history.back() guard composes
  // unchanged (destinations push via window.location.hash assignments,
  // which stay byte-unchanged).
  const switchLibraryView = (next: LibraryViewName) => {
    if (view.name === "list" && view.view === next) return;
    history.replaceState(null, "", VIEW_HREFS[next]);
    setView(parseHash());
  };

  // Plan 15-02 (D15-01/D15-02): the shell destination derived from the view.
  // ANY of the four list views is the Library destination (views are
  // state-within-destination — D14-13); review is the Annotations
  // destination (issue #210 rename; formerly the D15-06 Highlights
  // destination); discover is the Discover destination (issue #121);
  // article is Reader. Header stays presentational —
  // it consumes this for the shell-nav aria-current discipline (D15-09).
  const destination =
    view.name === "list" || view.name === "book"
      ? "library"
      : view.name === "review"
        ? "annotations"
        : view.name === "discover"
          ? "discover"
          : view.name === "collections" || view.name === "collection"
            ? "collections"
            : "reader";

  // Issue #82 (decision #68) — the shell Read destination. AppInner
  // consumes the ONE LibrarySnapshot (the same read model every surface
  // mounts) and derives the resume target through the ONE shared
  // derivation (deriveResumeTargets — the Continue-Reading rail's SAME
  // entries, first one wins: max savedAt, unfinished-filtered, book-aware
  // via the D12-07 resume chapter; no schema change, readingSessions
  // stays stats-only). Hidden ENTIRELY while the snapshot has not
  // settled (spare chrome, the rail's discipline) or the unfinished set
  // is empty — no disabled state, no library fallback.
  //
  // Issue #101 — the whole-library read is IDLE-DEFERRED here, through the
  // ONE deferred twin of the eager hook (useDeferredLibrarySnapshot — the
  // same loading/stale-while-revalidate/calm-error contract and the same
  // mount-time invalidation subscription; only the first load's START
  // moves: fonts settle, then the browser idles, then the snapshot module
  // and its derivation folds import and read — the deferral owns the
  // dynamic imports, so none of it rides the every-load chain). The
  // derivations are the pure folds over the settled snapshot, exactly the
  // eager path's useMemo shape.
  const {
    status: deferredStatus,
    snapshot: deferredSnapshot,
    derive,
  } = useDeferredLibrarySnapshot();
  const readTarget = useMemo(() => {
    if (deferredStatus !== "ready" || deferredSnapshot === null || derive === null) {
      return null;
    }
    return derive.deriveResumeTargets(deferredSnapshot)[0] ?? null;
  }, [deferredStatus, deferredSnapshot, derive]);
  // Issue #84 — the picker-suggestion stats for the ONE AddDialog (the
  // deriveTagStats fold — decision #71), derived from the same snapshot the
  // Read destination reads, so suggestion order cannot drift between
  // surfaces.
  const addTagStats = useMemo<TagStat[]>(() => {
    if (deferredStatus !== "ready" || deferredSnapshot === null || derive === null) {
      return [];
    }
    return derive.deriveTagStats(deferredSnapshot.articles, deferredSnapshot.books);
  }, [deferredStatus, deferredSnapshot, derive]);

  return (
    // Issue #198 — the ONE Settings-launch seam for surfaces deep in the tree.
    <SettingsLauncherContext.Provider value={openSettings}>
      <SkipLink />
      <Header
        onOpenSettings={() => openSettings()}
        settingsOpen={settingsOpen}
        onToggleMode={handleToggleMode}
        articleMounted={view.name === "article"}
        annotationCount={annotationCount}
        drawerOpen={drawerOpen}
        onToggleAnnotations={() => setDrawerOpen((v) => !v)}
        detailsOpen={detailsOpen}
        onToggleDetails={() => setDetailsOpen((v) => !v)}
        tocOpen={tocOpen}
        onToggleToc={() => setTocOpen((v) => !v)}
        destination={destination}
        readTarget={readTarget ? { articleId: readTarget.articleId } : null}
        openArticleId={view.name === "article" ? view.id : null}
        // Issue #15 — a collection import is not the header trigger's session.
        addOpen={addOpen && addDestination === null}
        onOpenAdd={openAdd}
        correctionViewActive={view.name === "article" && correctionViewActive}
        onToggleCorrectionView={() => correctionToggleHandlerRef.current?.()}
        readAloudEntry={view.name === "article" ? readAloudEntry : "hidden"}
        onToggleReadAloud={() => readAloudToggleHandlerRef.current?.()}
        onToggleFullPage={() => fullPageToggleHandlerRef.current?.()}
      />
      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialFocus={settingsFocus}
      />
      {/* Issue #84 (decision #70) — the ONE app-level AddDialog, mounted
          from its FIRST open onward (issue #112 — the open-prop flip owns
          every close path, focus restore included). ANY successful save
          invalidates the library snapshot (the LibraryView wiring
          precedent) so every mounted surface re-derives — issue #112: an
          article save does this WHILE the dialog stays open on its result
          screen (the new article is in Unread before the reader closes);
          a book save does it on its close-first landing. Issue #101 — the
          chunk loads on FIRST open (issue #95's mount is the cold-path
          cost); while addDialogReady is false the dialog renders nothing. */}
      {addDialogReady ? (
        <Suspense fallback={null}>
          <AddDialog
            open={addOpen}
            onCancel={() => setAddOpen(false)}
            // Issue #84/#112 — a save invalidates the ONE library read
            // model so every mounted surface re-derives. Issue #101 — the
            // call imports from the zero-dependency bus module: the
            // broadcast without the snapshot graph.
            onSaved={() => invalidateLibrarySnapshot()}
            // Issue #163 — the unchecked-success confirmation rides the
            // library's status region (see handleQuietSave).
            onQuietSave={handleQuietSave}
            tagStats={addTagStats}
            destination={addDestination}
            onReviewDetails={handleReviewDetails}
          />
        </Suspense>
      ) : null}
      {reviewDetailsReady && (
        <ReadingDetailsDialog
          open={reviewDetails !== null}
          article={reviewDetails?.article ?? null}
          onSaved={() => {
            invalidateLibrarySnapshot();
            finishReviewDetails();
          }}
          onCancel={finishReviewDetails}
        />
      )}
      <StorageRecoverySurfaces />
      {/* Plan 10-02 — three-view swap: list → review → article (branch
          order per the plan). ReviewView takes no props (it re-derives its
          whole state from Dexie on mount by design). Plan 10-03 threads
          jumpHighlightId into ArticleView's on-mount jump pipeline (readiness
          gate + D5-11 jump tail + history.replaceState suffix strip).
          The [view] reset effect above fires on review↔article swaps —
          desirable (drawer/count reset). */}
      <Suspense fallback={null}>
        {view.name === "list" ? (
          <LibraryView
            view={view.view}
            onSwitchView={switchLibraryView}
            warmMount={hasAppHistory}
            addOpen={addOpen}
            onOpenAdd={openAdd}
            savedNotice={addSavedNotice}
            onOpenExport={() => openSettings({ focus: "export-bundle" })}
          />
        ) : view.name === "review" ? (
          <ReviewView hasAppHistory={hasAppHistory} scopedArticleId={view.articleId} />
        ) : view.name === "discover" ? (
          <DiscoverView hasAppHistory={hasAppHistory} />
        ) : view.name === "collections" ? (
          <CollectionsView hasAppHistory={hasAppHistory} />
        ) : view.name === "book" ? (
          <BookView key={view.id} bookId={view.id} hasAppHistory={hasAppHistory} />
        ) : view.name === "collection" ? (
          <CollectionDetailView
            collectionId={view.id}
            hasAppHistory={hasAppHistory}
            onImportIntoCollection={openAddSession}
          />
        ) : (
          <ArticleView
            articleId={view.id}
            jumpHighlightId={view.jumpHighlightId}
            chapterScope={view.chapterScope}
            collectionId={view.collectionId}
            collectionEntryId={view.entryId}
            modeToggleHandlerRef={modeToggleHandlerRef}
            correctionToggleHandlerRef={correctionToggleHandlerRef}
            onCorrectionViewChange={setCorrectionViewActive}
            readAloudToggleHandlerRef={readAloudToggleHandlerRef}
            onReadAloudEntryChange={setReadAloudEntry}
            fullPageToggleHandlerRef={fullPageToggleHandlerRef}
            drawerOpen={drawerOpen}
            onCloseDrawer={() => setDrawerOpen(false)}
            detailsOpen={detailsOpen}
            onCloseDetails={() => setDetailsOpen(false)}
            tocOpen={tocOpen}
            onCloseToc={() => setTocOpen(false)}
            onAnnotationCountChange={setAnnotationCount}
            hasAppHistory={hasAppHistory}
          />
        )}
      </Suspense>
    </SettingsLauncherContext.Provider>
  );
}

export function App() {
  return (
    <SettingsProvider>
      <AppInner />
    </SettingsProvider>
  );
}

export { parseHash };
export type { View };
