// tests/component/library-lists.test.tsx
// Issue #246 — lists on the library page, through the real App router:
//   - the lists strip is spare chrome: not drawn while no list exists;
//   - with lists, the strip shows them (and the masthead's former
//     "Collections" link is gone);
//   - choosing a list shows it IN PLACE, resolved from the SAME settled
//     library snapshot — navigating library → list starts no second
//     whole-library load (the loader's call count does not move);
//   - a missing list says so calmly with a way back;
//   - the legacy #/collections/<id> link lands on #/lists/<id>.
// The persistence seams are stubbed resolved-empty (the App.test.tsx
// _librarySeams discipline) so the repository + lists mocks own the load.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";

vi.mock("../../src/content/repository", () => ({
  listArticles: vi.fn(),
  openArticle: vi.fn(),
}));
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
  return seamsResolvedEmpty(importOriginal, "listBooks", { ok: true, books: [] });
});
vi.mock("../../src/ingestion/library/tagsStore", async (importOriginal) => {
  const { seamsResolvedEmpty } = await import("./_librarySeams");
  return seamsResolvedEmpty(importOriginal, "loadAllTags", []);
});
vi.mock("../../src/persistence/collectionsStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/persistence/collectionsStore")>();
  return { ...actual, listCollections: vi.fn(), getCollection: vi.fn() };
});

import { App } from "../../src/App";
import { listArticles } from "../../src/content/repository";
import { listCollections } from "../../src/persistence/collectionsStore";
import { ArticleSchema, CollectionSchema } from "../../src/content/schema";
import type { Collection } from "../../src/content/schema";

const article = ArticleSchema.parse({
  id: "harbor-essays",
  revision: 1,
  lang: "en",
  provenance: {
    title: "Harbor Essays",
    retrievedAt: "2026-10-01T00:00:00.000Z",
    originalHtmlHash: `sha256:${"b".repeat(64)}`,
  },
  blocks: [{ kind: "paragraph", content: [{ text: "Body.", marks: [] }] }],
});

function list(id: string, name: string, createdAt: string, articleIds: string[] = []): Collection {
  return CollectionSchema.parse({
    schemaVersion: 1,
    id,
    name,
    entries: articleIds.map((articleId, i) => ({
      id: `${id}-entry-${i}`,
      target: { kind: "article", articleId },
      addedAt: createdAt,
    })),
    createdAt,
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
}

const winter = list("winter-queue", "Winter queue", "2026-10-02T00:00:00.000Z", [article.id]);
const morning = list("morning-queue", "Morning queue", "2026-10-01T00:00:00.000Z");

function setHash(hash: string) {
  window.location.hash = hash;
  window.dispatchEvent(new Event("hashchange"));
}

beforeEach(() => {
  vi.mocked(listArticles).mockReset();
  vi.mocked(listArticles).mockResolvedValue([article]);
  vi.mocked(listCollections).mockReset();
  history.replaceState(null, "", "#/");
});

describe("the lists strip (issue #246)", () => {
  it("is not drawn while no list exists — spare-chrome silence", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [] });
    render(<App />);
    await screen.findByRole("link", { name: /Harbor Essays/ });
    expect(screen.queryByRole("navigation", { name: "Lists" })).toBeNull();
    // The masthead's former Collections entry is gone.
    expect(screen.queryByRole("link", { name: "Collections" })).toBeNull();
  });

  it("shows every list, oldest first, with All readings current and New list last", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [winter, morning] });
    render(<App />);
    const strip = await screen.findByRole("navigation", { name: "Lists" });
    const links = within(strip).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("aria-label") ?? l.textContent)).toEqual([
      "All readings",
      "Morning queue, 0 readings",
      "Winter queue, 1 reading",
    ]);
    expect(within(strip).getByRole("link", { name: "All readings" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(within(strip).getByRole("link", { name: "Winter queue, 1 reading" })).toHaveAttribute(
      "href",
      "#/lists/winter-queue",
    );
    expect(within(strip).getByRole("button", { name: "New list" })).toBeInTheDocument();
  });
});

describe("a list in place (issue #246)", () => {
  it("opens from the same snapshot — no second library load — and marks its chip current", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [winter, morning] });
    render(<App />);
    await screen.findByRole("navigation", { name: "Lists" });
    await screen.findByRole("heading", { level: 2, name: /Articles/ });
    const loadsBefore = vi.mocked(listArticles).mock.calls.length;

    act(() => setHash("#/lists/winter-queue"));

    // The list's heading, its ordered entry resolved from the snapshot, and
    // the masthead still above it.
    expect(await screen.findByRole("heading", { level: 2, name: "Winter queue" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "My library" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Harbor Essays" })).toHaveAttribute(
      "href",
      `#/article/${article.id}/col/winter-queue/winter-queue-entry-0`,
    );
    // The sections give way to the list.
    expect(screen.queryByRole("heading", { level: 2, name: /Articles/ })).toBeNull();
    expect(screen.queryByText("Checking your readings…")).toBeNull();
    const strip = screen.getByRole("navigation", { name: "Lists" });
    expect(within(strip).getByRole("link", { name: "Winter queue, 1 reading" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(strip).getByRole("link", { name: "All readings" })).not.toHaveAttribute(
      "aria-current",
    );
    // THE speed contract: navigating library → list read nothing again.
    expect(vi.mocked(listArticles).mock.calls.length).toBe(loadsBefore);
    expect(vi.mocked(listCollections).mock.calls.length).toBeGreaterThan(0);

    // And back to all readings: the sections return, still no reload.
    act(() => setHash("#/"));
    expect(await screen.findByRole("heading", { level: 2, name: /Articles/ })).toBeVisible();
    expect(vi.mocked(listArticles).mock.calls.length).toBe(loadsBefore);
  });

  it("a missing list says so calmly, with a way back to all readings", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [winter] });
    history.replaceState(null, "", "#/lists/no-such-list");
    render(<App />);
    expect(
      await screen.findByRole("heading", { level: 2, name: "This list doesn't exist." }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to all readings" })).toHaveAttribute(
      "href",
      "#/",
    );
  });

  it("the legacy #/collections/<id> link lands on #/lists/<id>, shown in place", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [winter] });
    history.replaceState(null, "", "#/collections/winter-queue");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 2, name: "Winter queue" })).toBeVisible();
    expect(window.location.hash).toBe("#/lists/winter-queue");
  });
});
