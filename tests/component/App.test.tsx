// tests/component/App.test.tsx
// Component tests for the hash router's fragment-vs-route distinction
// (Gap 3 / UAT test 10). The router must treat only "#/"-prefixed hashes as
// app routes; bare fragment anchors (#fn-N, #fn-ref-N, #main) are native
// in-page scroll targets and must NOT swap the view (else the scroll target
// is unmounted before the browser can scroll to it). The repository seam is
// mocked (mirrors FixtureList/ArticleView test conventions) so the test
// asserts ROUTER behavior in isolation from the loader.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

// vi.mock is hoisted above imports — the factory must not reference outer
// variables. We mock the module, then drive it via vi.mocked(...).
vi.mock("../../src/content/repository", () => ({
  listArticles: vi.fn(),
  openArticle: vi.fn(),
}));

// Issue #101 — the library snapshot composes EVERY store seam in one
// Promise.all; in jsdom (no IndexedDB in this file) the un-mocked seams
// reject on open, so once the lazy LibraryView chunk lands the snapshot can
// settle ERROR before the pending-load window can be observed. Stub the
// persistence seams resolved-empty (_librarySeams, the shared helper — the
// rest of each module stays real via importOriginal) so the PENDING
// listArticles mock alone owns the load state — the loading-chrome contract
// this file pins.
vi.mock("../../src/persistence/locationStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllLocations", []);
});
vi.mock("../../src/persistence/highlightsStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllHighlights", []);
});
vi.mock("../../src/persistence/notesStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllNotes", []);
});
vi.mock("../../src/persistence/articleNotesStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllArticleNotes", []);
});
vi.mock("../../src/persistence/readingSessionsStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllReadingSessions", []);
});
vi.mock("../../src/persistence/booksStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "listBooks", {
    ok: true,
    books: [],
  });
});
vi.mock("../../src/ingestion/library/tagsStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllTags", []);
});

// Issue #155 (review P6) — the persistent-storage request follows the first
// save, never app start (Firefox prompts on persist()). Observed at its
// module seam; the request's own outcomes are pinned in
// tests/unit/persistence/persistent-storage.test.ts.
vi.mock("../../src/persistence/persistentStorage", () => ({
  requestPersistentStorageOnce: vi.fn(async () => "unsupported"),
  readPersistentStorage: vi.fn(async () => false),
}));

import { App, parseHash } from "../../src/App";
import { requestPersistentStorageOnce } from "../../src/persistence/persistentStorage";
import { canonicalLegacyHash } from "../../src/routes/legacyHash";
import { listArticles, openArticle } from "../../src/content/repository";
import type { CanonicalArticle } from "../../src/content/types";

const listArticlesMock = vi.mocked(listArticles);
const openArticleMock = vi.mocked(openArticle);

const stubArticle = (): CanonicalArticle => ({
  id: "a-one",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/a-one",
    title: "Article One",
    author: "An Author",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks: [{ kind: "paragraph", content: [{ text: "Body.", marks: [] }] }],
  footnotes: [],
});

const article = stubArticle();

beforeEach(() => {
  listArticlesMock.mockReset();
  openArticleMock.mockReset();
  // jsdom persists window.location across tests in the same file — reset the
  // hash so each test starts from a known location.
  window.location.hash = "";
});

describe("parseHash — route parser (unit)", () => {
  // replaceState, not location.hash: these pure parser cases must not queue
  // hashchange events that land on the App renders later in this file.
  it("maps '#/article/<id>' to the article view", () => {
    history.replaceState(null, "", "#/article/a-one");
    expect(parseHash()).toEqual({ name: "article", id: "a-one" });
  });

  it("maps an empty hash to the list view", () => {
    history.replaceState(null, "", "");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  it("maps a bare '#/' to the list view", () => {
    history.replaceState(null, "", "#/");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  it("maps an unrecognized route hash to the list view", () => {
    window.location.hash = "#/article/"; // trailing slash — no id capture
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
    history.replaceState(null, "", "#/unknown/route");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  // Plan 14-02 (D14-12/D14-16) — reading-state view segments are REAL hash
  // routes. Strengthen-only: every case above stays the same grammar
  // contract, extended with the view field; article /h/ and #/review cases
  // stay byte-stable. Issue #240 — the retired Unread and In progress views
  // land on Unfinished (canonicalLegacyHash rewrites their URL to '#/').
  it.each(["#/unread", "#/in-progress"])("maps the retired '%s' to Unfinished", (hash) => {
    history.replaceState(null, "", hash);
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  it("maps '#/all' to the list view with view 'all' (Unfinished owns '#/')", () => {
    history.replaceState(null, "", "#/all");
    expect(parseHash()).toEqual({ name: "list", view: "all" });
  });

  it("maps '#/finished' to the list view with view 'finished'", () => {
    history.replaceState(null, "", "#/finished");
    expect(parseHash()).toEqual({ name: "list", view: "finished" });
  });

  it("maps an unknown '#/…' view segment to the Unfinished landing (D14-16 fallback)", () => {
    // Unknown #/ segments fall back to All — the existing unknown-route →
    // list discipline extended to the view field; no new error surface.
    history.replaceState(null, "", "#/unknown-view");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  // Plan 10-02 (D10-03, RECV-01.h) — the /h/ deep-link grammar + the
  // destination route (see the Plan 15-01 Highlights cases below).
  // Strengthen-only: every case above stays byte-stable.
  it("maps '#/article/<id>/h/<highlightId>' to the article view with jumpHighlightId", () => {
    history.replaceState(null, "", "#/article/a-one/h/hl-123");
    expect(parseHash()).toEqual({
      name: "article",
      id: "a-one",
      jumpHighlightId: "hl-123",
    });
  });

  it("maps '#/article/<id>/h/' (trailing slash, empty id) to the list view", () => {
    // The optional /h/ group requires [^/]+ — an empty capture fails the
    // group AND the $ anchor, so the whole regex misses and the parser
    // falls through to the list fallback. This documents that behavior.
    history.replaceState(null, "", "#/article/a-one/h/");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  it("maps '#/review/x' (unknown sub-route) to the list view", () => {
    history.replaceState(null, "", "#/review/x");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  // The destination renames: the internal grammar name stays "review" (OQ3
  // resolution: user-facing vocabulary renames, the internal View name does
  // not). The reader-menu consolidation names the destination Notebook:
  // #/notebook is the CANONICAL route, and every former canonical
  // (#/annotations — issue #210, #/highlights — D15-06, and the original
  // #/review) parses to the same view; canonicalLegacyHash (below) gives
  // App's onHash the URL to normalize to via history.replaceState. The
  // aliases carry the same ?article= query grammar as the canonical route.
  it.each(["#/notebook", "#/annotations", "#/highlights", "#/review"])(
    "maps '%s' to the review view",
    (hash) => {
      history.replaceState(null, "", hash);
      expect(parseHash()).toEqual({ name: "review" });
    },
  );

  it.each(["#/notebook/x", "#/annotations/x", "#/highlights/x"])(
    "maps '%s' (unknown sub-route) to the list view",
    (hash) => {
      // The D14-16 fallback discipline: only the exact literals route.
      history.replaceState(null, "", hash);
      expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
    },
  );

  // Issue #76 (decision #72) — the review route's ONE URL-borne scope:
  // `#/notebook?article=<id>`. The `#/path?k=v` grammar; only `article`
  // is read; missing/empty degrades to the unscoped view (no silent
  // garbage — an unknown value is just an id the view reports honestly
  // through the "(deleted article)" chip).
  it("maps '#/notebook?article=<id>' to the review view with the scope id", () => {
    history.replaceState(null, "", "#/notebook?article=a-one");
    expect(parseHash()).toEqual({ name: "review", articleId: "a-one" });
  });

  it("maps '#/notebook?article=' (empty value) to the unscoped review view", () => {
    history.replaceState(null, "", "#/notebook?article=");
    expect(parseHash()).toEqual({ name: "review" });
  });

  it("maps '#/notebook?foo=bar' (unknown query key) to the unscoped review view", () => {
    history.replaceState(null, "", "#/notebook?foo=bar");
    expect(parseHash()).toEqual({ name: "review" });
  });

  it("ignores extra query keys and keeps the article scope", () => {
    history.replaceState(null, "", "#/notebook?foo=bar&article=a-one");
    expect(parseHash()).toEqual({ name: "review", articleId: "a-one" });
  });

  it("maps '#/notebook?' (bare question mark) to the unscoped review view", () => {
    history.replaceState(null, "", "#/notebook?");
    expect(parseHash()).toEqual({ name: "review" });
  });

  it.each(["#/annotations", "#/highlights", "#/review"])(
    "maps '%s?article=<id>' (legacy + scope) with the scope kept",
    (hash) => {
      history.replaceState(null, "", `${hash}?article=a-one`);
      expect(parseHash()).toEqual({ name: "review", articleId: "a-one" });
    },
  );

  // Issue #121 — the Feed destination (formerly Discover): #/feed is
  // canonical, #/discover a legacy alias; both closed literals.
  it.each(["#/feed", "#/discover"])("maps '%s' to the feed view", (hash) => {
    history.replaceState(null, "", hash);
    expect(parseHash()).toEqual({ name: "discover" });
  });

  it("maps '#/feed/x' (unknown sub-route) to the list view", () => {
    history.replaceState(null, "", "#/feed/x");
    expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
  });

  // Issue #246 — a list opens IN PLACE on the library: '#/lists/<id>' is
  // the library alternative carrying the list id (the same LibraryView
  // instance — no second load); the former '#/collections/<id>' parses the
  // same (canonicalLegacyHash rewrites its URL).
  it.each(["#/lists/list-7", "#/collections/list-7"])(
    "maps '%s' to the library view showing that list in place",
    (hash) => {
      history.replaceState(null, "", hash);
      expect(parseHash()).toEqual({ name: "list", view: "unfinished", listId: "list-7" });
    },
  );

  it.each(["#/lists", "#/collections", "#/lists/", "#/lists/Bad_Id", "#/lists/a/b"])(
    "maps '%s' to the plain library (no list)",
    (hash) => {
      history.replaceState(null, "", hash);
      expect(parseHash()).toEqual({ name: "list", view: "unfinished" });
    },
  );
});

describe("canonicalLegacyHash — old destination links normalize", () => {
  it.each([
    ["#/annotations", "#/notebook"],
    ["#/highlights", "#/notebook"],
    ["#/review", "#/notebook"],
    ["#/annotations?article=a-one", "#/notebook?article=a-one"],
    ["#/review?article=a-one", "#/notebook?article=a-one"],
    ["#/discover", "#/feed"],
    ["#/unread", "#/"],
    ["#/in-progress", "#/"],
    // Issue #246 — collections became lists, shown in place on the library.
    ["#/collections", "#/"],
    ["#/lists", "#/"],
    ["#/collections/list-7", "#/lists/list-7"],
  ])("rewrites '%s' to '%s'", (legacy, canonical) => {
    expect(canonicalLegacyHash(legacy)).toBe(canonical);
  });

  it.each([
    "#/notebook",
    "#/notebook?article=a-one",
    "#/feed",
    "#/",
    "#/finished",
    "#/all",
    "#/annotations/x",
    "#/discover?x",
    "#/lists/list-7",
  ])("leaves '%s' alone", (hash) => {
    expect(canonicalLegacyHash(hash)).toBeNull();
  });
});

describe("App — fragment hashes do not swap the view (Gap 3)", () => {
  it("a '#fn-1' hashchange does NOT unmount the article view", async () => {
    listArticlesMock.mockResolvedValue([article]);
    openArticleMock.mockResolvedValue(article);

    // Start on the article route.
    window.location.hash = "#/article/a-one";
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Article One" });

    // A bare fragment hash must NOT trigger a route swap. In jsdom, assigning
    // window.location.hash may not fire hashchange synchronously, so dispatch
    // the event explicitly (Event is sufficient — the handler reads the hash
    // directly; HashChangeEvent is not required).
    window.location.hash = "#fn-1";
    window.dispatchEvent(new Event("hashchange"));

    // Article stays mounted (h1 still present); the fixture list is NOT
    // rendered ("My library" h1 absent).
    expect(screen.getByRole("heading", { level: 1, name: "Article One" })).not.toBeNull();
    expect(screen.queryByRole("heading", { level: 1, name: "My library" })).toBeNull();
  });

  it("a '#fn-ref-1' hashchange does NOT unmount the article view", async () => {
    listArticlesMock.mockResolvedValue([article]);
    openArticleMock.mockResolvedValue(article);

    window.location.hash = "#/article/a-one";
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Article One" });

    window.location.hash = "#fn-ref-1";
    window.dispatchEvent(new Event("hashchange"));

    expect(screen.getByRole("heading", { level: 1, name: "Article One" })).not.toBeNull();
    expect(screen.queryByRole("heading", { level: 1, name: "My library" })).toBeNull();
  });
});

describe("App — route hashes still swap the view", () => {
  it("a '#/article/<id>' hashchange swaps list → article", async () => {
    listArticlesMock.mockResolvedValue([article]);
    openArticleMock.mockResolvedValue(article);

    // Start on the list (empty hash → list on initial mount).
    window.location.hash = "";
    render(<App />);
    // Issue #101 — LibraryView is a lazy route chunk now, so the h1 lands
    // one microtask later (the async chunk import); findByRole observes the
    // SAME contract (library chrome present during the pending load).
    expect(await screen.findByRole("heading", { level: 1, name: "My library" })).not.toBeNull();
    // The feedback aside mounts only after the library load settles, so the
    // link is asserted asynchronously — findByRole retries until the mock
    // resolves. Its pending-load ABSENCE is pinned by the never-settling
    // test at the bottom of this file.
    expect(
      await screen.findByRole("link", {
        name: "Share feedback on GitHub (opens in a new tab)",
      }),
    ).toHaveAttribute(
      "href",
      "https://github.com/thelemina418/lem-reader/issues/new?template=feature-request.yml&title=%5BFeedback%5D%3A%20",
    );

    // Navigate to the article route.
    window.location.hash = "#/article/a-one";
    window.dispatchEvent(new Event("hashchange"));

    await screen.findByRole("heading", { level: 1, name: "Article One" });
    expect(screen.queryByRole("heading", { level: 1, name: "My library" })).toBeNull();
  });
});

// Quick 260908-nk2 — the library's .project-feedback aside is gated on the
// settled load (status !== "loading" in LibraryView): during the initial
// load the page is short enough that the aside sat INSIDE the viewport and
// the feedback link flashed before rows pushed it below the fold. The
// never-settling mock pins that exact loading window indefinitely; the
// settled-state render is already covered by the converted findByRole
// assertion in the route-swap test above.
describe("App — feedback aside never flashes during the library load", () => {
  it("the feedback link is absent from the DOM while the load is pending", async () => {
    listArticlesMock.mockReturnValue(new Promise(() => {}));

    window.location.hash = "";
    render(<App />);

    // Issue #101 — LibraryView is a lazy route chunk now; await the chrome
    // (the chunk import resolves while the listArticles promise below never
    // settles) so the assertions still observe the PENDING-load state.
    expect(await screen.findByRole("heading", { level: 1, name: "My library" })).not.toBeNull();
    expect(
      screen.queryByRole("link", {
        name: "Share feedback on GitHub (opens in a new tab)",
      }),
    ).toBeNull();

    // Issue #98 review — the honest library copy is PINNED (the acceptance
    // criterion: the copy updates flow through the tests). The load speaks
    // through the ONE status region with the library-worded string —
    // never the article route's "Opening article…". Since the library took
    // the loading card, the words arrive with the card (a quick open shows
    // and says nothing): the card's line, and the one announcement.
    expect(
      await screen.findByText("Opening your library…", { selector: ".reader-loading-label" }),
    ).not.toBeNull();
    expect(
      screen.getByText("Opening your library…", { selector: ".status p, .status" }),
    ).not.toBeNull();
    expect(screen.queryByText("Opening article…")).toBeNull();
  });
});

// Issue #98 review — the library load ERROR copy is pinned too: the
// acceptance criterion names both strings ("Opening your library…" /
// "Couldn't open your library.") and the review found neither exercised by
// any test. The error speaks the library-worded failure + its follow-up
// through the status region (the state-kind table's ERROR kind: named
// honestly, with a next step).
describe("App — the library load error speaks the library-worded copy", () => {
  it("renders 'Couldn't open your library.' + the follow-up sentence", async () => {
    listArticlesMock.mockRejectedValue(new Error("dexie unavailable"));
    window.location.hash = "";
    render(<App />);

    expect(await screen.findByText("Couldn't open your library.")).not.toBeNull();
    expect(
      screen.getByText(
        "Your library could not be loaded. Reload the page to try again; if it still fails, check that this browser can use local storage.",
      ),
    ).not.toBeNull();
  });
});

describe("App — persistent storage (issue #155)", () => {
  it("does not ask the browser to keep the library when the app starts", async () => {
    listArticlesMock.mockResolvedValue([]);
    render(<App />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(requestPersistentStorageOnce)).not.toHaveBeenCalled();
  });
});
