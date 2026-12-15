// tests/component/ArticleView.test.tsx
// Component tests for the article-view route (DOC-03 provenance header +
// source-URL link reverse-tabnabbing defense; DOC-06 disclosure rendered by
// the body). The repository seam (openArticle) is mocked so the test asserts
// COMPONENT behavior in isolation.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createRef } from "react";
import { render, screen, waitFor, act } from "@testing-library/react";

// vi.mock is hoisted above imports — the factory must not reference outer
// variables. We mock the module, then drive it via vi.mocked(openArticle).
vi.mock("../../src/content/repository", () => ({
  listArticles: vi.fn(),
  openArticle: vi.fn(),
}));

// Plan 14-03 Task 3 — deterministic restore-fall-through control. The real
// loadLocation in this jsdom env classifies Dexie-unavailable into
// {ok:false} (a silent fall-through); the mock pins the SAME branch shape
// deterministically ({ok:true, location:null} — first open, nothing to
// restore) so the h1-default focus wiring is observable without timing.
// Everything else in the module (saveLocation for useScrollSave) stays real.
vi.mock("../../src/persistence/locationStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/persistence/locationStore")>();
  return { ...actual, loadLocation: vi.fn() };
});

import { ArticleView } from "../../src/routes/ArticleView";
import type { ArticleViewProps } from "../../src/routes/ArticleView";
import { openArticle } from "../../src/content/repository";
import { loadLocation } from "../../src/persistence/locationStore";
import type { CanonicalArticle } from "../../src/content/types";
import { SettingsProvider } from "../../src/settings/SettingsContext";
import { DEFAULT_SETTINGS } from "../../src/settings/defaults";
import { SETTINGS_MIRROR_KEY } from "../../src/settings/settingsMirror";

const openArticleMock = vi.mocked(openArticle);
const loadLocationMock = vi.mocked(loadLocation);

/**
 * ArticleView now mounts useMeasurement (Phase 3), which calls useSettings —
 * so component tests must render inside <SettingsProvider> or the hook
 * throws. DEFAULT_SETTINGS + an in-memory provider are sufficient: the
 * measurement engine runs but its commit lands in DEV-only debug state,
 * not in any element this test asserts on.
 *
 * Phase 4 Plan 04-04 cascade: ArticleView now requires a modeToggleHandlerRef
 * (the D4-10 bridge to the header ModeToggle). The test passes a fresh ref.
 */
function renderWithProvider(ui: React.ReactElement) {
  return render(<SettingsProvider>{ui}</SettingsProvider>);
}

/** Build the required ArticleView props, including the D4-10 bridge ref +
 * Phase 5 Plan 05-03 drawer/annotation-count props + the Plan 13-04 back-
 * affordance flag (false = the "#/" fallback branch; the unit surface
 * doesn't exercise navigation) + the Plan 13-10 tag-popover props (closed —
 * the popover surface stays display:none in jsdom) + the Plan 18-02 TOC
 * props (closed — same jsdom popover-display discipline). */
function withProps(articleId: string): {
  articleId: string;
  modeToggleHandlerRef: ArticleViewProps["modeToggleHandlerRef"];
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  detailsOpen: boolean;
  onCloseDetails: () => void;
  tocOpen: boolean;
  onCloseToc: () => void;
  onAnnotationCountChange: (n: number) => void;
  hasAppHistory: boolean;
} {
  return {
    articleId,
    modeToggleHandlerRef: createRef(),
    drawerOpen: false,
    onCloseDrawer: () => {},
    detailsOpen: false,
    onCloseDetails: () => {},
    tocOpen: false,
    onCloseToc: () => {},
    onAnnotationCountChange: () => {},
    hasAppHistory: false,
  };
}

const fullArticle = (): CanonicalArticle => ({
  id: "stub-article",
  revision: 1,
  lang: "en",
  provenance: {
    sourceUrl: "https://example.com/posts/stub",
    title: "Stub Article",
    author: "Stub Author",
    publishedAt: "2026-01-15T00:00:00Z",
    retrievedAt: "2026-07-28T00:00:00Z",
    originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  blocks: [
    // The body starts at h2 — the article title h1 is rendered once by
    // ArticleView from provenance (one h1 per page, a11y best practice).
    { kind: "heading", level: 2, content: [{ text: "A section", marks: [] }] },
    { kind: "paragraph", content: [{ text: "A body paragraph.", marks: [] }] },
  ],
  footnotes: [],
});

beforeEach(() => {
  openArticleMock.mockReset();
  // Plan 14-03 Task 3: default the restore to the first-open fall-through
  // ({ok:true, location:null}) for EVERY test in this file — a mockReset
  // vi.fn() would return undefined and crash the restore effect's .then.
  // Both this and the real jsdom path ({ok:false}) take the same silent
  // no-banner fall-through branch.
  loadLocationMock.mockReset();
  loadLocationMock.mockResolvedValue({ ok: true, location: null });
  // Plan 13-09 (G4): under the paginated default, jsdom's layout-less
  // measurement never settles, so ArticleView stays in the paginatedPending
  // branch (measurement clone + placeholder viewport — by design, the
  // scrolling surface must NOT paint). The metadata spot carrying the
  // DOC-03 source link only mounts on a settled surface, so these
  // component tests pin SCROLLING mode via the app's own lazy-init mirror
  // (the POLISH-01 mechanism): Dexie is unavailable in this jsdom env, so
  // hydration fails quiet and the mirror value holds for the whole test.
  localStorage.setItem(
    SETTINGS_MIRROR_KEY,
    JSON.stringify({ ...DEFAULT_SETTINGS, readingMode: "scrolling" }),
  );
});

describe("ArticleView (DOC-03)", () => {
  it("renders the article title in an <h1>", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    expect(await screen.findByRole("heading", { level: 1, name: "Stub Article" })).not.toBeNull();
  });

  it("renders a safe source-URL link (target=_blank, rel=noopener noreferrer)", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    const link = await screen.findByRole("link", { name: /Originally published at/ });
    expect(link).not.toBeNull();
    expect(link.getAttribute("target")).toBe("_blank");
    const rel = link.getAttribute("rel") ?? "";
    expect(rel).toContain("noopener");
    expect(rel).toContain("noreferrer");
    expect(link.getAttribute("href")).toBe("https://example.com/posts/stub");
  });

  it("includes a visually-hidden 'opens in a new tab' announcement", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    expect(await screen.findByText(/opens in a new tab/i)).not.toBeNull();
  });

  it("does NOT render a Footnotes region when the article has no footnotes", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    expect(screen.queryByRole("region", { name: "Footnotes" })).toBeNull();
  });

  // Issue #205 — the loading card appears only after ~300 ms (a quick open
  // never flashes it); a plain article keeps "Opening article…" exactly, on
  // the card and in the one polite announcement.
  it("shows 'Opening article…' after a short delay while loading", async () => {
    openArticleMock.mockReturnValue(new Promise<CanonicalArticle | null>(() => {}));
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    expect(screen.queryByText("Opening article…")).toBeNull();
    expect(
      await screen.findByText("Opening article…", { selector: ".reader-loading-label" }),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Opening article…");
  });

  it("shows the error copy when openArticle rejects", async () => {
    openArticleMock.mockRejectedValue(new Error("boom"));
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await waitFor(() => {
      expect(screen.getByText("Couldn't open this article.")).not.toBeNull();
    });
    expect(screen.getByText(/The article could not be loaded/)).not.toBeNull();
    expect(screen.getByRole("status")).not.toBeNull();
  });

  it("shows the error copy when openArticle resolves null (article not found)", async () => {
    openArticleMock.mockResolvedValue(null);
    renderWithProvider(<ArticleView {...withProps("does-not-exist")} />);
    await waitFor(() => {
      expect(screen.getByText("Couldn't open this article.")).not.toBeNull();
    });
    expect(screen.getByText(/The article could not be loaded/)).not.toBeNull();
    expect(screen.getByRole("status")).not.toBeNull();
  });
});

// Plan 14-03 Task 2 (D14-02/D14-06/D14-07 — Pitfall 7 boundary: jsdom owns
// title STRINGS only; the deep-link/restore/browser timing proofs are Plan
// 14-04's e2e scope). The three cases pin the per-destination title forms
// exactly per the UI-SPEC Copywriting table, including the " — Keepbook"
// suffix assembled by the shared pageMeta helper.
describe("ArticleView document.title (Plan 14-03 Task 2)", () => {
  // jsdom shares one document across tests in a file — reset to the static
  // index.html default so each case observes only its own write.
  beforeEach(() => {
    document.title = "Keepbook";
  });

  it('sets "<provenance.title> — Keepbook" when a standalone article resolves', async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    await waitFor(() => {
      expect(document.title).toBe("Stub Article — Keepbook");
    });
  });

  it('sets "Couldn\'t open this article — Keepbook" when openArticle rejects (D14-06)', async () => {
    openArticleMock.mockRejectedValue(new Error("boom"));
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", {
      level: 1,
      name: "Couldn't open this article.",
    });
    await waitFor(() => {
      // No trailing period before the suffix — the visible h1 keeps its
      // own period (UI-SPEC Copywriting).
      expect(document.title).toBe("Couldn't open this article — Keepbook");
    });
  });

  it("writes NO title while the article is null and status is loading (transient state — T-14-06)", async () => {
    openArticleMock.mockReturnValue(new Promise<CanonicalArticle | null>(() => {}));
    document.title = "Unchanged sentinel";
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    expect(
      await screen.findByText("Opening article…", { selector: ".reader-loading-label" }),
    ).not.toBeNull();
    // Flush microtasks — a transient-state write would surface here; the
    // previous/static title must stand until real truth arrives.
    await act(async () => {});
    expect(document.title).toBe("Unchanged sentinel");
  });
});

// Plan 14-03 Task 3 (D14-01/D14-03/D14-06) — the route-change h1 focus
// WIRING at jsdom level (Pitfall 7 boundary: focus timing/rAF machinery in
// real engines is Plan 14-04 Task 2's browser scope — the deep-link-wins
// (D14-05) and restore-wins (D14-10) orderings are proven there). These
// three cases pin the wiring: warm fresh-article arrival focuses the h1,
// cold arrival never does, and a warm error arrival focuses the error h1.
describe("ArticleView route-change h1 focus (Plan 14-03 Task 3)", () => {
  it("focuses the article h1 on a warm fresh-article arrival with nothing to restore (D14-01)", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    const props = { ...withProps("stub-article"), hasAppHistory: true };
    renderWithProvider(<ArticleView {...props} />);
    const h1 = await screen.findByRole("heading", {
      level: 1,
      name: "Stub Article",
    });
    // The restore effect's fall-through (loadLocation resolves null) is
    // microtask-timed — poll for the focus call.
    await waitFor(() => {
      expect(document.activeElement).toBe(h1);
    });
  });

  it("does NOT focus the article h1 on a cold load (D14-03 immunity)", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    // withProps defaults hasAppHistory to false — the cold-arrival shape.
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    const h1 = await screen.findByRole("heading", {
      level: 1,
      name: "Stub Article",
    });
    // Wait for the restore fall-through to have actually RUN, then flush —
    // otherwise the negative assertion could pass vacuously before the
    // branch executes.
    await waitFor(() => {
      expect(loadLocationMock).toHaveBeenCalledWith("stub-article", 1);
    });
    await act(async () => {});
    expect(document.activeElement).not.toBe(h1);
  });

  it("focuses the error h1 on a warm error arrival (D14-06 parity)", async () => {
    openArticleMock.mockRejectedValue(new Error("boom"));
    const props = { ...withProps("stub-article"), hasAppHistory: true };
    renderWithProvider(<ArticleView {...props} />);
    const errorH1 = await screen.findByRole("heading", {
      level: 1,
      name: "Couldn't open this article.",
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(errorH1);
    });
  });
});

// Issue #98 (decision #96) — corrupt-location honesty. A persisted location
// row that fails its Zod parse at restore time ({ok:false, reason:"corrupt"})
// must surface HONESTLY: the calm visible note in the article-top meta + the
// same sentence announced through the dedicated visually-hidden status
// region — while reading proceeds from the top and the view never crashes.
// The "unavailable"/"unupgradeable" reasons stay the pre-#98 silent
// fall-through (the StorageBanner covers settings WRITE failures only).
describe("ArticleView corrupt-location honesty (issue #98)", () => {
  // Issue #98 review — the copy carries a next step (the ERROR kind's law:
  // named honestly, WITH a next step — never blamed on the reader).
  const CORRUPT_COPY =
    "Couldn't return to where you were. The saved reading position couldn't be read, so the article opened at the beginning. You can keep reading, or scroll to find your place.";

  it("renders the honest note + announce for a corrupt row and keeps the article usable", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    let resolveLocation!: (result: { ok: false; reason: "corrupt" }) => void;
    loadLocationMock.mockReturnValue(
      new Promise((resolve) => {
        resolveLocation = resolve;
      }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    // No crash: the article itself still renders.
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    // Article loading and location restoration are independent. Hold the
    // restore until after the heading renders to pin the CI race explicitly.
    expect(screen.queryByText(CORRUPT_COPY)).toBeNull();
    await act(async () => resolveLocation({ ok: false, reason: "corrupt" }));
    // The visible calm note rides the article-top meta (and the SAME
    // sentence rides the hidden region below — hence getAllByText).
    expect(screen.getAllByText(CORRUPT_COPY).length).toBe(2);
    expect(document.querySelector("p.meta.restore-note")?.textContent).toBe(CORRUPT_COPY);
    // The same sentence announces through the dedicated hidden region.
    const hiddenRegions = Array.from(document.querySelectorAll("main .status.visually-hidden"));
    expect(
      hiddenRegions.some((r) => r.textContent === CORRUPT_COPY),
      "the corrupt-location sentence must ride a visually-hidden status region",
    ).toBe(true);
  });

  it("does NOT surface the note for the silent fall-through reasons", async () => {
    openArticleMock.mockResolvedValue(fullArticle());
    loadLocationMock.mockResolvedValue({ ok: false, reason: "unavailable" });
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    await act(async () => {});
    expect(screen.queryByText(CORRUPT_COPY)).toBeNull();
    const hiddenRegions = Array.from(document.querySelectorAll("main .status.visually-hidden"));
    expect(hiddenRegions.some((r) => r.textContent === CORRUPT_COPY)).toBe(false);
  });
});

// ADR-0003 (reading-first ingestion) — the flagged-article note region. An
// admitted-flagged article discloses its limits AT THE TOP of the reading
// view, in the article-top meta: the low-confidence sentence (with the
// "See the original" escape hatch when a sourceUrl exists), the
// partial-content header + per-part warning lines, and the degraded-anchor
// sentence. Silence for clean articles — never a placeholder.
describe("ArticleView flagged-article note region (ADR-0003)", () => {
  const flaggedArticle = (meta: {
    extractionConfidence: "high" | "low";
    extractionWarnings: string[];
    annotationsDegraded?: boolean;
    readingOrderUncertainPages?: number[];
  }): CanonicalArticle => ({
    ...fullArticle(),
    ingestionMeta: {
      source: "url",
      originalHtmlHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ...meta,
    },
  });

  it("renders the low-confidence sentence with a safe See-the-original link when a URL exists", async () => {
    openArticleMock.mockResolvedValue(
      flaggedArticle({ extractionConfidence: "low", extractionWarnings: [] }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    // The note paragraph carries the sentence PLUS the link, so query the
    // element and assert on its own text + child anchor.
    const note = document.querySelector("p.extraction-note");
    expect(note?.textContent).toContain(
      "This article may be incomplete or inaccurate — it could not be read reliably.",
    );
    const noteLink = note?.querySelector("a");
    expect(noteLink).not.toBeNull();
    expect(noteLink?.getAttribute("href")).toBe("https://example.com/posts/stub");
    expect(noteLink?.getAttribute("target")).toBe("_blank");
    expect(noteLink?.getAttribute("rel") ?? "").toContain("noopener");
  });

  it("renders the partial-content header, the See-the-original link, and each warning line", async () => {
    openArticleMock.mockResolvedValue(
      flaggedArticle({
        extractionConfidence: "high",
        extractionWarnings: [
          "2 parts of the original could not be displayed",
          "1 image could not be included",
        ],
      }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    const header = document.querySelector(".partial-content-heading");
    expect(header?.textContent).toContain("Some content could not be processed.");
    // The escape hatch rides the partial-content header.
    expect(header?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/posts/stub");
    // Each warning line renders as its own list item.
    const items = Array.from(document.querySelectorAll(".partial-content-note ul li")).map(
      (li) => li.textContent,
    );
    expect(items).toEqual([
      "2 parts of the original could not be displayed",
      "1 image could not be included",
    ]);
  });

  it("renders the degraded-anchoring sentence for an annotationsDegraded article", async () => {
    openArticleMock.mockResolvedValue(
      flaggedArticle({
        extractionConfidence: "high",
        extractionWarnings: [],
        annotationsDegraded: true,
      }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    expect(await screen.findByText("Highlights may be unreliable on this article.")).not.toBeNull();
  });

  it("renders the uncertain-reading-order sentence naming the pages, with the original link (ADR 0016)", async () => {
    openArticleMock.mockResolvedValue(
      flaggedArticle({
        extractionConfidence: "high",
        extractionWarnings: [],
        readingOrderUncertainPages: [1, 20],
      }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    const note = document.querySelector(".reading-order-note");
    expect(note?.textContent).toBe(
      "The reading order on pages 1 and 20 was worked out from the layout and may be out of sequence. See the original (opens in a new tab).",
    );
    expect(note?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/posts/stub");
  });

  it("renders NO note lines for a clean confident article — silence, never a placeholder", async () => {
    openArticleMock.mockResolvedValue(
      flaggedArticle({ extractionConfidence: "high", extractionWarnings: [] }),
    );
    renderWithProvider(<ArticleView {...withProps("stub-article")} />);
    await screen.findByRole("heading", { level: 1, name: "Stub Article" });
    expect(screen.queryByText("Some content could not be processed.")).toBeNull();
    expect(screen.queryByText("Highlights may be unreliable on this article.")).toBeNull();
    expect(document.querySelector(".reading-order-note")).toBeNull();
    expect(
      screen.queryByText(
        "This article may be incomplete or inaccurate — it could not be read reliably.",
      ),
    ).toBeNull();
  });
});
