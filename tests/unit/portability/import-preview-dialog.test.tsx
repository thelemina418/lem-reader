// tests/unit/portability/import-preview-dialog.test.tsx
// Plan 09-05 — RTL component truth for ImportPreviewDialog (D9-11).
// Per the SettingsPanel.test.tsx precedent (Pitfall 2), jsdom is NOT
// authoritative for <dialog> focus-trap/inert/backdrop BEHAVIOR — those are
// proven by the 09-06 e2e across real engines. Here we assert the
// application-level concerns the plan locks:
//   - the summary counts text renders from a synthetic ImportPreviewData,
//   - the Cancel import button carries [data-initial-focus] (Pitfall 8 —
//     non-destructive default focus),
//   - the Import button is present (the sole onProceed path),
//   - override plumbing: flipping the highlight-id select to Keep both and
//     submitting calls onProceed with overrides whose highlight-id is
//     keep-both and whose other kinds remain skip (D9-14 defaults),
//   - the preferences checkbox initial state follows applyPreferencesDefault
//     (D9-12 fresh-device detection).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

// jsdom implements the HTMLDialogElement interface but NOT showModal/close
// behavior. Stub the two methods at the prototype level so the dialog sync
// effect exercises its real code path (mirrors SettingsPanel.test.tsx).
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  });
});

import { ImportPreviewDialog } from "../../../src/reader/ImportPreviewDialog";
import type {
  ImportPreviewData,
  MetadataConflictDetail,
  Overrides,
} from "../../../src/portability/conflicts";

/** A synthetic preview with every conflict kind present so the whole
 * grouped list renders, including the id-kind three-option selects.
 * (Book counts ride the 12-07 preview shape; the summary sentence's copy
 * is 12-06+ UI scope.) */
function samplePreview(applyPreferencesDefault: boolean): ImportPreviewData {
  return {
    incoming: {
      books: 1,
      articles: 4,
      highlights: 6,
      notes: 2,
      articleNotes: 0,
      bookmarks: 0,
      locations: 3,
      collections: 1,
    },
    added: {
      books: 1,
      articles: 3,
      highlights: 6,
      notes: 1,
      articleNotes: 0,
      bookmarks: 0,
      locations: 3,
      collections: 1,
    },
    conflicts: [
      {
        kind: "article-revision",
        count: 1,
        sampleIds: ["article-a"],
      },
      {
        kind: "highlight-id",
        count: 2,
        sampleIds: ["hl-1", "hl-2"],
      },
    ],
    resolution: { confident: 5, ambiguous: 1, orphan: 0 },
    fixtureBackedHighlights: 1,
    metadataConflicts: [], // Phase 17 17-04 — no metadata conflicts in this base preview
    applyPreferencesDefault,
    danglingAssetArticles: 0, // Phase 20 20-05
    unresolvedCollections: 0, // issue #248 — no refused collections in this base preview
    conflictingCollections: 0, // issue #248/#249 — no kept-local conflicts in this base preview
    collectionConflicts: [], // issue #249 — no per-collection choice rows in this base preview
    detachedArticleNotes: 0,
    detachedBookmarks: 0, // issue #211 — no detached-note skips in this base preview
    unverifiedLocations: 0, // issue #144 — no unidentified positions in this base preview
    corrections: { incoming: 0, notApplied: 0, setAside: 0 }, // spec #68 — none in this base preview
  };
}

const DEFAULTS: Overrides = {
  book: "skip",
  "article-revision": "skip",
  "article-content-divergence": "skip",
  "article-metadata-override": "skip",
  "highlight-id": "skip",
  "note-id": "skip",
  "article-note-id": "skip",
  "bookmark-id": "skip",
  location: "skip",
};

function renderDialog(overrides?: {
  preview?: ImportPreviewData;
  onProceed?: (o: Overrides, applyPreferences: boolean) => void;
}) {
  const onProceed = overrides?.onProceed ?? vi.fn().mockResolvedValue(undefined);
  render(
    <ImportPreviewDialog
      open={true}
      preview={overrides?.preview ?? samplePreview(false)}
      onProceed={onProceed}
      onCancel={vi.fn()}
    />,
  );
  return { onProceed };
}

describe("ImportPreviewDialog — preview copy + override plumbing (D9-11)", () => {
  it("renders the summary counts sentence from the preview data", () => {
    renderDialog();
    // The sentence is one text node: incoming counts with "(N new)" where
    // added differs from incoming (articles 4→3 new, notes 2→1 new).
    expect(
      screen.getByText(
        "This bundle contains 4 articles (3 new), 6 highlights, 2 notes (1 new), 0 article notes, 3 reading positions, and 1 list.",
      ),
    ).toBeTruthy();
  });

  it("renders conflict lines, warning lines, and the preferences checkbox", () => {
    renderDialog();
    expect(screen.getByText(/1 conflicting article with a different version/)).toBeTruthy();
    expect(screen.getByText(/2 conflicting highlights/)).toBeTruthy();
    expect(screen.getByText(/1 highlight will import as ambiguous/)).toBeTruthy();
    expect(screen.getByText(/1 highlight anchor to bundled sample articles/)).toBeTruthy();
    expect(screen.getByLabelText("Apply imported reading preferences")).toBeTruthy();
  });

  it("carries [data-initial-focus] on Cancel import (Pitfall 8) and renders the Import button", () => {
    renderDialog();
    const cancel = screen.getByRole("button", { name: "Cancel import" });
    expect(cancel.hasAttribute("data-initial-focus")).toBe(true);
    // The Import button is the sole onProceed path (load-bearing handler).
    expect(screen.getByRole("button", { name: "Import" })).toBeTruthy();
  });

  // ── Phase 20 (20-05, IMG-04): the dangling-asset warning entries — the
  // 20-UI-SPEC §Copywriting verbatim strings, singular + plural (the
  // no-broken-refs gate's honest disclosure; anatomy otherwise byte-stable).
  it("renders the verbatim singular dangling-asset warning for one skipped article", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        danglingAssetArticles: 1,
      },
    });
    expect(
      screen.getByText(
        "1 article will be skipped because its images aren't included in the bundle.",
      ),
    ).toBeTruthy();
  });

  it("renders the verbatim plural dangling-asset warning with the honest count", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        danglingAssetArticles: 3,
      },
    });
    expect(
      screen.getByText(
        "3 articles will be skipped because their images aren't included in the bundle.",
      ),
    ).toBeTruthy();
  });

  it("renders no dangling-asset warning when the gate skipped nothing", () => {
    renderDialog(); // samplePreview: danglingAssetArticles 0
    expect(
      screen.queryByText(/will be skipped because (its|their) images aren't included/),
    ).toBeNull();
  });

  // ── Issue #144: positions the bundle can't name the text of are refused,
  // and the preview says so up front (singular + plural).
  it("warns that one reading position will be skipped", () => {
    renderDialog({ preview: { ...samplePreview(false), unverifiedLocations: 1 } });
    expect(
      screen.getByText(
        "1 reading position will be skipped because the bundle doesn't include the version of the article it was saved on.",
      ),
    ).toBeTruthy();
  });

  it("warns how many reading positions will be skipped", () => {
    renderDialog({ preview: { ...samplePreview(false), unverifiedLocations: 4 } });
    expect(
      screen.getByText(
        "4 reading positions will be skipped because the bundle doesn't include the versions of the articles they were saved on.",
      ),
    ).toBeTruthy();
  });

  // ── Issue #248: the collection boundary-gate warnings — the honest
  // disclosure that an invalid collection is refused WHOLE (never silently
  // stripped) and a conflicting collection keeps the LOCAL row until the
  // #249 workflow offers choices. Singular + plural, verbatim.
  it("renders the verbatim singular unresolved-collection warning", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        unresolvedCollections: 1,
      },
    });
    expect(
      screen.getByText(
        "1 list will be skipped because one of its readings isn't available or its entries aren't valid.",
      ),
    ).toBeTruthy();
  });

  it("renders the verbatim plural unresolved-collection warning with the honest count", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        unresolvedCollections: 2,
      },
    });
    expect(
      screen.getByText(
        "2 lists will be skipped because their readings aren't available or their entries aren't valid.",
      ),
    ).toBeTruthy();
  });

  it("renders the verbatim conflicting-collection warning naming the reader's choice", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        conflictingCollections: 1,
      },
    });
    expect(
      screen.getByText(
        "1 list in the bundle differs from your matching list — you'll choose for it.",
      ),
    ).toBeTruthy();
  });

  it("renders the verbatim plural conflicting-collection warning naming the reader's choice", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        conflictingCollections: 4,
      },
    });
    expect(
      screen.getByText(
        "4 lists in the bundle differ from your matching lists — you'll choose for each.",
      ),
    ).toBeTruthy();
  });

  // Spec #68 / issue #77 — the bundle's corrections, admitted up front.
  it("says how many imported corrections won't fit, and which are set aside", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        corrections: { incoming: 5, notApplied: 2, setAside: 1 },
      },
    });
    expect(
      screen.getByText("2 corrections won't fit their article and will be kept as not applied."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Corrections for 1 article will be set aside: the copy on this device keeps its own corrections.",
      ),
    ).toBeTruthy();
  });

  it("says nothing about corrections when every one fits", () => {
    renderDialog({
      preview: {
        ...samplePreview(false),
        corrections: { incoming: 3, notApplied: 0, setAside: 0 },
      },
    });
    expect(screen.queryByText(/correction/i)).toBeNull();
  });

  it("renders no collection warnings when the boundary refused and conflicted nothing", () => {
    renderDialog(); // samplePreview: both counts 0
    expect(screen.queryByText(/list will be skipped|lists will be skipped/)).toBeNull();
    expect(screen.queryByText(/list in the bundle diff/)).toBeNull();
  });

  it("defaults every override select to Skip and offers Keep both only for the id kinds", () => {
    renderDialog();
    const articleSelect = screen.getByLabelText(
      "Import choice for articles with a different version",
    ) as HTMLSelectElement;
    expect(articleSelect.value).toBe("skip");
    expect(Array.from(articleSelect.options).map((o) => o.value)).toEqual(["skip", "overwrite"]);

    const highlightSelect = screen.getByLabelText(
      "Import choice for highlights",
    ) as HTMLSelectElement;
    expect(highlightSelect.value).toBe("skip");
    expect(Array.from(highlightSelect.options).map((o) => o.value)).toEqual([
      "skip",
      "overwrite",
      "keep-both",
    ]);
  });

  it("submitting after flipping highlight-id to Keep both calls onProceed with keep-both there and skip elsewhere", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    renderDialog({ onProceed });
    const highlightSelect = screen.getByLabelText("Import choice for highlights");
    act(() => {
      fireEvent.change(highlightSelect, { target: { value: "keep-both" } });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    expect(onProceed).toHaveBeenCalledTimes(1);
    const [overrides, applyPreferences] = onProceed.mock.calls[0] as [Overrides, boolean];
    expect(overrides).toEqual({
      ...DEFAULTS,
      "highlight-id": "keep-both",
    });
    // The synthetic preview's fresh-device default is false here.
    expect(applyPreferences).toBe(false);
  });

  it("preferences checkbox initial state follows applyPreferencesDefault (D9-12)", () => {
    renderDialog({ preview: samplePreview(true) });
    expect(
      (screen.getByLabelText("Apply imported reading preferences") as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("an ESC-originated close (open prop still true) routes cleanup through onCancel; the controlled close does not", () => {
    // 09-06 Rule 1 regression lock: Esc closes the native dialog WITHOUT the
    // parent knowing — the close listener must call onCancel so the parent's
    // import state machine + file input reset on EVERY close path. The
    // controlled close (Proceed/Cancel already flipped the open prop) must
    // NOT re-invoke onCancel (it would wipe the Proceed status message).
    const onCancel = vi.fn();
    const { container, rerender } = render(
      <ImportPreviewDialog
        open={true}
        preview={samplePreview(false)}
        onProceed={vi.fn().mockResolvedValue(undefined)}
        onCancel={onCancel}
      />,
    );
    const dlg = container.querySelector("dialog.import-preview");
    expect(dlg).not.toBeNull();
    // ESC path: dispatch `close` while the open prop is still true.
    act(() => {
      dlg!.dispatchEvent(new Event("close", { bubbles: false }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    // Controlled path: parent flips open → the sync effect calls close() →
    // the same `close` event fires, but openRef is now false → no onCancel.
    rerender(
      <ImportPreviewDialog
        open={false}
        preview={samplePreview(false)}
        onProceed={vi.fn().mockResolvedValue(undefined)}
        onCancel={onCancel}
      />,
    );
    act(() => {
      dlg!.dispatchEvent(new Event("close", { bubbles: false }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1); // still exactly the ESC call
  });
});

// ── Phase 17 (17-04 Task 3): per-item metadata choice (D17-11) ───────────────

/** A preview whose ONLY conflict is the metadata kind — SIX conflicted
 * articles (one past the sampleIds cap of 5) so the per-item list must
 * render beyond the cap. Article 1 carries explicit override values; the
 * rest exercise the effective-name-only display. */
function sampleMetadataPreview(): ImportPreviewData {
  const details: MetadataConflictDetail[] = [1, 2, 3, 4, 5, 6].map((n) => ({
    id: `art-meta-${n}`,
    localName: `Local Name ${n}`,
    incomingName: `Incoming Name ${n}`,
    ...(n === 1
      ? {
          localReaderTitle: `Local Name ${n}`,
          incomingReaderTitle: `Incoming Name ${n}`,
        }
      : {}),
  }));
  return {
    incoming: {
      books: 0,
      articles: 6,
      highlights: 0,
      notes: 0,
      articleNotes: 0,
      bookmarks: 0,
      locations: 0,
      collections: 0,
    },
    added: {
      books: 0,
      articles: 0,
      highlights: 0,
      notes: 0,
      articleNotes: 0,
      bookmarks: 0,
      locations: 0,
      collections: 0,
    },
    conflicts: [
      {
        kind: "article-metadata-override",
        count: 6,
        sampleIds: details.slice(0, 5).map((d) => d.id),
      },
    ],
    metadataConflicts: details,
    resolution: { confident: 0, ambiguous: 0, orphan: 0 },
    fixtureBackedHighlights: 0,
    applyPreferencesDefault: false,
    danglingAssetArticles: 0, // Phase 20 20-05
    unresolvedCollections: 0, // issue #248
    conflictingCollections: 0, // issue #248
    collectionConflicts: [], // issue #249
    detachedArticleNotes: 0,
    detachedBookmarks: 0, // issue #211 — no detached-note skips in this preview
    unverifiedLocations: 0, // issue #144
    corrections: { incoming: 0, notApplied: 0, setAside: 0 }, // spec #68
  };
}

// ── Issue #249: the per-collection conflict choice ─────────────────────

/** A preview whose collection conflict is present — TWO conflicted
 * collections (one keep-local-safe, one whose local arm no longer
 * resolves) so the choice rows and the honest invalid reason both render. */
function sampleCollectionsPreview(): ImportPreviewData {
  return {
    ...samplePreview(false),
    incoming: { ...samplePreview(false).incoming, collections: 2 },
    added: { ...samplePreview(false).added, collections: 0 },
    conflictingCollections: 2,
    collectionConflicts: [
      {
        id: "coll-choice-0001",
        localName: "My order",
        incomingName: "Their order",
        localEntryCount: 1,
        incomingEntryCount: 2,
        localValid: true,
      },
      {
        id: "coll-choice-0002",
        localName: "Broken plan",
        incomingName: "Their plan",
        localEntryCount: 3,
        incomingEntryCount: 2,
        localValid: false,
        localInvalidReason: "a reading isn't available",
      },
    ],
  };
}

describe("ImportPreviewDialog — per-collection conflict choice (issue #249)", () => {
  it("renders a collapsed disclosure; expanding shows EVERY conflicted collection with both names and counts", () => {
    renderDialog({ preview: sampleCollectionsPreview() });
    // Collapsed by default: no per-collection controls until disclosed.
    expect(screen.queryByLabelText("Import choice for My order")).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    expect(screen.getByLabelText("Import choice for My order")).toBeTruthy();
    expect(screen.getByText("My order (1)"))!.toBeTruthy();
    expect(screen.getByText("Their order (2)"))!.toBeTruthy();
    expect(screen.getByLabelText("Import choice for Broken plan")).toBeTruthy();
    expect(screen.getByText("Broken plan (3)"))!.toBeTruthy();
    expect(screen.getByText("Their plan (2)"))!.toBeTruthy();
  });

  it("offers keep mine / use imported / keep both on every row, defaulting to keep mine", () => {
    renderDialog({ preview: sampleCollectionsPreview() });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    const first = screen.getByLabelText("Import choice for My order") as HTMLSelectElement;
    expect(first.value).toBe("keep-mine");
    expect(Array.from(first.options).map((o) => o.textContent)).toEqual([
      "Keep mine",
      "Use imported",
      "Keep both",
    ]);
  });

  it("renders the clear reason when keep-local is not safe", () => {
    renderDialog({ preview: sampleCollectionsPreview() });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    expect(screen.getByText("Can't keep yours as is: a reading isn't available.")).toBeTruthy();
    // The valid row carries no reason.
    expect(screen.queryByText(/Can't keep yours as is: .*My order/)).toBeNull();
  });

  it("proceeding carries the per-collection choices as two separate id sets", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    renderDialog({ preview: sampleCollectionsPreview(), onProceed });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    act(() => {
      fireEvent.change(screen.getByLabelText("Import choice for My order"), {
        target: { value: "keep-both" },
      });
    });
    act(() => {
      fireEvent.change(screen.getByLabelText("Import choice for Broken plan"), {
        target: { value: "use-imported" },
      });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    expect(onProceed).toHaveBeenCalledTimes(1);
    const call = onProceed.mock.calls[0] as unknown[];
    const useImported = call[3] as Set<string>;
    const keepBoth = call[4] as Set<string>;
    expect(useImported.has("coll-choice-0002")).toBe(true);
    expect(useImported.size).toBe(1);
    expect(keepBoth.has("coll-choice-0001")).toBe(true);
    expect(keepBoth.size).toBe(1);
  });

  it("moving a row between choices migrates it between the two payload sets", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    renderDialog({ preview: sampleCollectionsPreview(), onProceed });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    const select = screen.getByLabelText("Import choice for My order");
    act(() => {
      fireEvent.change(select, { target: { value: "use-imported" } });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    let call = onProceed.mock.calls[0] as unknown[];
    expect((call[3] as Set<string>).has("coll-choice-0001")).toBe(true);
    expect((call[4] as Set<string>).size).toBe(0);
    // Now keep-both — the id must LEAVE the use-imported set.
    act(() => {
      fireEvent.change(select, { target: { value: "keep-both" } });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    call = onProceed.mock.calls[1] as unknown[];
    expect((call[3] as Set<string>).size).toBe(0);
    expect((call[4] as Set<string>).has("coll-choice-0001")).toBe(true);
  });

  it("resets the per-collection choices and disclosure when the dialog reopens", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(
      <ImportPreviewDialog
        open={true}
        preview={sampleCollectionsPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    act(() => {
      fireEvent.change(screen.getByLabelText("Import choice for My order"), {
        target: { value: "keep-both" },
      });
    });
    rerender(
      <ImportPreviewDialog
        open={false}
        preview={sampleCollectionsPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    rerender(
      <ImportPreviewDialog
        open={true}
        preview={sampleCollectionsPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    expect(container.querySelector("dialog.import-preview")).not.toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show lists" }));
    });
    const first = screen.getByLabelText("Import choice for My order") as HTMLSelectElement;
    expect(first.value).toBe("keep-mine");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    const call = onProceed.mock.calls[0] as unknown[];
    expect((call[4] as Set<string>).size).toBe(0);
  });

  it("renders no collection disclosure when nothing conflicts", () => {
    renderDialog(); // samplePreview: conflictingCollections 0, collectionConflicts []
    expect(screen.queryByRole("button", { name: "Show lists" })).toBeNull();
  });
});

describe("ImportPreviewDialog — per-item metadata choice (17-04, D17-11)", () => {
  it("renders the metadata conflict summary row with the pinned KIND_LABELS copy", () => {
    renderDialog({ preview: sampleMetadataPreview() });
    expect(
      screen.getByText(/6 conflicting articles or books with a different title or author/),
    ).toBeTruthy();
  });

  it("expands to list EVERY conflicted article beyond the cap-5 samples, local and incoming names visible", () => {
    renderDialog({ preview: sampleMetadataPreview() });
    // Collapsed by default: the per-item rows are hidden until disclosed.
    expect(screen.queryByLabelText("Import choice for Local Name 6")).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show articles" }));
    });
    // ALL SIX rows render (sampleIds caps at 5 — the per-item choice must
    // not), each showing the local effective name and the incoming name.
    for (const n of [1, 2, 3, 4, 5, 6]) {
      expect(screen.getByLabelText(`Import choice for Local Name ${n}`)).toBeTruthy();
      expect(screen.getByText(`Incoming Name ${n}`)).toBeTruthy();
    }
    expect(screen.getByText("Local Name 6")).toBeTruthy();
  });

  it("defaults every per-item choice to Keep mine; Proceed carries an EMPTY take-incoming set", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    renderDialog({ preview: sampleMetadataPreview(), onProceed });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show articles" }));
    });
    const first = screen.getByLabelText("Import choice for Local Name 1") as HTMLSelectElement;
    expect(first.value).toBe("keep-mine");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    expect(onProceed).toHaveBeenCalledTimes(1);
    const [overrides, applyPreferences, takeIncoming] = onProceed.mock.calls[0] as [
      Overrides,
      boolean,
      Set<string>,
    ];
    expect(overrides["article-metadata-override"]).toBe("skip");
    expect(applyPreferences).toBe(false);
    expect(takeIncoming.size).toBe(0);
  });

  it("toggling an article to Use imported adds the id to the payload; toggling back removes it", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    renderDialog({ preview: sampleMetadataPreview(), onProceed });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show articles" }));
    });
    const second = screen.getByLabelText("Import choice for Local Name 2");
    act(() => {
      fireEvent.change(second, { target: { value: "use-imported" } });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    let takeIncoming = (onProceed.mock.calls[0] as unknown[])[2] as Set<string>;
    expect(takeIncoming.has("art-meta-2")).toBe(true);
    expect(takeIncoming.size).toBe(1);

    // Toggle back to Keep mine → the id leaves the payload.
    act(() => {
      fireEvent.change(second, { target: { value: "keep-mine" } });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    takeIncoming = (onProceed.mock.calls[1] as unknown[])[2] as Set<string>;
    expect(takeIncoming.size).toBe(0);
  });

  it("offers keep-both nowhere on the metadata kind select (skip/overwrite only — KEEP_BOTH_KINDS narrowing)", () => {
    renderDialog({ preview: sampleMetadataPreview() });
    const kindSelect = screen.getByLabelText(
      "Import choice for articles or books with a different title or author",
    ) as HTMLSelectElement;
    expect(kindSelect.value).toBe("skip");
    expect(Array.from(kindSelect.options).map((o) => o.value)).toEqual(["skip", "overwrite"]);
  });

  it("resets per-item state when the dialog reopens (the open-transition reset path mirrors)", () => {
    const onProceed = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(
      <ImportPreviewDialog
        open={true}
        preview={sampleMetadataPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show articles" }));
    });
    act(() => {
      fireEvent.change(screen.getByLabelText("Import choice for Local Name 3"), {
        target: { value: "use-imported" },
      });
    });
    // Controlled close (parent flips open), then reopen — fresh choices on
    // every open, per-item state included (the 09-06 close-path lesson).
    rerender(
      <ImportPreviewDialog
        open={false}
        preview={sampleMetadataPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    rerender(
      <ImportPreviewDialog
        open={true}
        preview={sampleMetadataPreview()}
        onProceed={onProceed}
        onCancel={vi.fn()}
      />,
    );
    expect(container.querySelector("dialog.import-preview")).not.toBeNull();
    // The disclosure ALSO reset — reopen starts collapsed; re-expand to
    // reach the per-item controls, then the toggled choice must be gone.
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Show articles" }));
    });
    const third = screen.getByLabelText("Import choice for Local Name 3") as HTMLSelectElement;
    expect(third.value).toBe("keep-mine");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
    });
    const takeIncoming = (onProceed.mock.calls[0] as unknown[])[2] as Set<string>;
    expect(takeIncoming.size).toBe(0);
  });
});
