// tests/unit/collections/add-to-list-dialog.test.tsx
// Issue #246 — the Add to list dialog: every list with a checkbox (checked
// = the list already holds this reading), toggling adds/removes the entry
// at once and says so politely, and "New list…" names a list and adds the
// reading in one step. With no list yet, the name field is the first
// control. Every landed write broadcasts the snapshot invalidation so the
// library's strip re-derives.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AddToListDialog } from "../../../src/routes/collections/AddToListDialog";
import { CollectionSchema } from "../../../src/content/schema";
import type { Collection, CollectionEntryTarget } from "../../../src/content/schema";

vi.mock("../../../src/persistence/collectionsStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/persistence/collectionsStore")>();
  return {
    ...actual,
    listCollections: vi.fn(),
    addCollectionEntry: vi.fn(),
    removeCollectionEntry: vi.fn(),
    createCollection: vi.fn(),
  };
});
vi.mock("../../../src/ingestion/library/librarySnapshotBus", () => ({
  invalidateLibrarySnapshot: vi.fn(),
}));
import {
  addCollectionEntry,
  createCollection,
  listCollections,
  removeCollectionEntry,
} from "../../../src/persistence/collectionsStore";
import { invalidateLibrarySnapshot } from "../../../src/ingestion/library/librarySnapshotBus";

const target: CollectionEntryTarget = { kind: "article", articleId: "harbor-essays" };
const reading = { target, title: "Harbor Essays" };

function list(id: string, name: string, createdAt: string, holds: boolean): Collection {
  return CollectionSchema.parse({
    schemaVersion: 1,
    id,
    name,
    entries: holds ? [{ id: `${id}-e`, target, addedAt: createdAt }] : [],
    createdAt,
    updatedAt: createdAt,
  });
}

beforeAll(() => {
  // jsdom has no native dialog lifecycle; browser specs own focus truth.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});

beforeEach(() => {
  vi.mocked(listCollections).mockReset();
  vi.mocked(addCollectionEntry).mockReset();
  vi.mocked(removeCollectionEntry).mockReset();
  vi.mocked(createCollection).mockReset();
  vi.mocked(invalidateLibrarySnapshot).mockReset();
});

describe("Add to list (issue #246)", () => {
  it("lists every list, oldest first, checked where the reading already is", async () => {
    const holding = list("winter", "Winter queue", "2026-10-02T00:00:00.000Z", true);
    const empty = list("morning", "Morning queue", "2026-10-01T00:00:00.000Z", false);
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [holding, empty] });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes.map((b) => b.getAttribute("data-list-id"))).toEqual(["morning", "winter"]);
    expect(screen.getByRole("checkbox", { name: "Winter queue" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Morning queue" })).not.toBeChecked();
    expect(screen.getByText("“Harbor Essays”")).toBeInTheDocument();
  });

  it("ticking a box adds the whole-reading entry at once and announces it", async () => {
    const empty = list("morning", "Morning queue", "2026-10-01T00:00:00.000Z", false);
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [empty] });
    vi.mocked(addCollectionEntry).mockResolvedValue({
      outcome: "added",
      collection: list("morning", "Morning queue", "2026-10-01T00:00:00.000Z", true),
    });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Morning queue" }));
    expect(await screen.findByText("Added “Harbor Essays” to Morning queue.")).toBeInTheDocument();
    expect(addCollectionEntry).toHaveBeenCalledWith("morning", target);
    expect(screen.getByRole("checkbox", { name: "Morning queue" })).toBeChecked();
    expect(invalidateLibrarySnapshot).toHaveBeenCalledTimes(1);
  });

  it("unticking removes the reading's entry and says it stays in the library", async () => {
    const holding = list("winter", "Winter queue", "2026-10-02T00:00:00.000Z", true);
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [holding] });
    vi.mocked(removeCollectionEntry).mockResolvedValue({
      outcome: "removed",
      collection: list("winter", "Winter queue", "2026-10-02T00:00:00.000Z", false),
    });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Winter queue" }));
    expect(
      await screen.findByText(
        "Removed “Harbor Essays” from Winter queue. It stays in your library.",
      ),
    ).toBeInTheDocument();
    expect(removeCollectionEntry).toHaveBeenCalledWith("winter", "winter-e");
    expect(screen.getByRole("checkbox", { name: "Winter queue" })).not.toBeChecked();
    expect(invalidateLibrarySnapshot).toHaveBeenCalledTimes(1);
  });

  it("a failed add says so and leaves the box unticked", async () => {
    const empty = list("morning", "Morning queue", "2026-10-01T00:00:00.000Z", false);
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [empty] });
    vi.mocked(addCollectionEntry).mockRejectedValue(new Error("quota"));
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Morning queue" }));
    expect(
      await screen.findByText("Couldn't add “Harbor Essays” to Morning queue. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Morning queue" })).not.toBeChecked();
    expect(invalidateLibrarySnapshot).not.toHaveBeenCalled();
  });

  it("with no list yet, the name field comes first and makes the first list with the reading in it", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [] });
    const created = list("first", "Essays to reread", "2026-12-01T00:00:00.000Z", false);
    vi.mocked(createCollection).mockResolvedValue(created);
    vi.mocked(addCollectionEntry).mockResolvedValue({
      outcome: "added",
      collection: list("first", "Essays to reread", "2026-12-01T00:00:00.000Z", true),
    });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    const field = await screen.findByLabelText("Name your first list");
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "  Essays to reread  " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create and add" }));
    });
    expect(createCollection).toHaveBeenCalledWith("Essays to reread");
    expect(addCollectionEntry).toHaveBeenCalledWith("first", target);
    expect(
      await screen.findByText("Created Essays to reread and added “Harbor Essays”."),
    ).toBeInTheDocument();
    const box = screen.getByRole("checkbox", { name: "Essays to reread" });
    expect(box).toBeChecked();
    await waitFor(() => expect(box).toHaveFocus());
    expect(invalidateLibrarySnapshot).toHaveBeenCalled();
  });

  it("New list… opens the name field beside existing lists; Escape folds it back", async () => {
    const empty = list("morning", "Morning queue", "2026-10-01T00:00:00.000Z", false);
    vi.mocked(listCollections).mockResolvedValue({ ok: true, collections: [empty] });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "New list…" }));
    const field = screen.getByLabelText("New list");
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.keyDown(field, { key: "Escape" });
    const button = await screen.findByRole("button", { name: "New list…" });
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("a failed lists read says so, never an empty claim", async () => {
    vi.mocked(listCollections).mockResolvedValue({ ok: false, reason: "unavailable" });
    render(<AddToListDialog open reading={reading} onClose={() => {}} />);
    expect(
      await screen.findByText("Couldn't open your lists. Close and try again."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Name your first list")).toBeNull();
  });
});
